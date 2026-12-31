#!/usr/bin/env node
import { reviewShop } from './mcp/review.js';
import path from 'node:path';
import { homedir } from 'node:os';
import { openCatalog, packageVersions } from './core/catalog.js';
import { openWriters } from './core/writers.js';
import { loadConfig } from './config.js';
import { hydrateStore, loadPrebuiltIndex, loadBundledRecords } from './core/engine.js';
import { syncRepo } from './core/git.js';
import { automationConfig } from './mcp/automation-access.js';
import { authoringConfig } from './mcp/task-authoring-api.js';
import { startMcpServer } from './mcp/server.js';

async function bootstrap() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage: mechanic-mcp (runs MCP server on stdio)');
    console.log('Public updates every 5 minutes. MECHANIC_OFFLINE=1 disables them. MECHANIC_DATA_PATH pins local data.');
    console.log('Tools: search_tasks, search_docs, get_task, get_doc, similar_tasks, refresh_index.');
    console.log('Try the get-started-mechanic prompt or ask for a fictional order using get_event_topic. No sign-in needed.');
    console.log('Offline writing guides for Tasks, Forms and Functions. Validate Forms and Functions locally.');
    console.log('Optional read-only automation summaries require shop owner permission and MECHANIC_AI_ACCESS=production.');
    console.log('Shop previews and saves require staging setup. Live changes need a separate opt-in. See README.');
    console.log('Use --review-shop example.myshopify.com for one-time reviews or short development sessions.');
    process.exit(0);
  }

  const authoring = authoringConfig();
  if (reviewShop(process.argv) && (authoring || automationConfig())) {
    throw new Error('Use a separate MCP process for staff reviews and development sessions.');
  }
  const config = loadConfig();

  const bundled = await loadBundledRecords(config.dataDir);
  const local = async () => {
    if (!config.offline) await Promise.all([syncRepo(config.docs), syncRepo(config.tasks)]);
    return hydrateStore(config);
  };
  const initial = bundled ? await hydrateStore(config, loadPrebuiltIndex(config.dataDir), bundled) : await local();
  let store = initial;
  const cacheDir = path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache'), 'mechanic-mcp', 'v1');
  const catalog = bundled && !config.customData
    ? await openCatalog(initial, cacheDir, config.offline, await packageVersions(config.dataDir))
    : undefined;

  const writers = catalog ? await openWriters(cacheDir, config.offline) : undefined;
  const refresh = async () => {
    if (catalog && writers) return (await Promise.all([catalog.refresh(), writers.refresh()])).join('\n');
    if (bundled) return 'Using the configured local snapshot. Public updates disabled.';
    store = await local();
    return 'Rebuilt local index';
  };

  const stop = await startMcpServer({
    authoring,
    automationAccess: automationConfig(),
    reviewShop: reviewShop(process.argv),
    getStore: catalog?.getStore ?? (() => store),
    onDocsChanged: catalog?.onDocsChanged,
    writers,
    refresh,
  });

  // Never wait for the network before accepting requests, even on first use.
  const background = () => {
    refresh().then(status => {
      if (/using local copy|memory only/.test(status)) console.error(status);
    }).catch(() => console.error('Refresh failed. Keeping local data.'));
  };
  if (catalog && !config.offline) background();
  const timer = (!config.offline && (catalog || !bundled))
    ? setInterval(background, config.syncIntervalMinutes * 60_000).unref()
    : undefined;
  const shutdown = async () => {
    clearInterval(timer);
    await stop();
  };

  const handleSignal = async (signal: string) => {
    console.error(`Received ${signal}, shutting down...`);
    await shutdown();
    process.exit(0);
  };

  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  return { shutdown };
}

bootstrap().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
