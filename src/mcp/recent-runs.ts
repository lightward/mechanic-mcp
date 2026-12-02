import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export function registerRecentRunTools(server: McpServer, env: NodeJS.ProcessEnv = process.env) {
  const token = env.MECHANIC_DEBUG_TOKEN;
  const shop = env.MECHANIC_SHOP_DOMAIN;
  if (!token && !shop) return;
  if (!token || !shop || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) {
    throw new Error('Shop debugging requires MECHANIC_DEBUG_TOKEN and a MECHANIC_SHOP_DOMAIN ending in .myshopify.com.');
  }

  async function read(path: string, params: Record<string, string | undefined> = {}) {
    const url = new URL(path, 'https://api.mechanic.dev');
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, 'X-Mechanic-Shop-Domain': shop!, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as {message?: string};
      return { isError: true, content: [{ type: 'text' as const, text: `Mechanic API ${response.status}: ${body.message || response.statusText}` }] };
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(await response.json()) }] };
  }

  const root = { task_id: z.string().uuid(), run_id: z.string().uuid(), step: z.string().max(2048).optional().describe('Step reference returned by trace_task_run. Omit for the root.') };
  const annotations = { readOnlyHint: true, destructiveHint: false };
  const taskOutcome = 'For a task, ok=true means it rendered. completed_at confirms its direct actions finished. Compare action_runs_count, action_runs_completed_count, and action_runs_completed_with_error_count to identify pending or failed actions.';
  server.registerTool('list_recent_task_runs', {
    description: `Find the two most recent started runs of one installed shop task by exact name or UUID. ${taskOutcome}`,
    inputSchema: { task: z.string().min(1).max(512) }, annotations,
  }, async ({task}) => z.string().uuid().safeParse(task).success
    ? read(`/v1/tasks/${task}/runs`)
    : read('/v1/recent_runs', {task_name: task}));
  server.registerTool('trace_task_run', {
    description: `Read one branch of a recent run. Follow child step references. Use next_after for the same branch. ${taskOutcome} A processed event can have scheduled child tasks. A run with ok=null and stopped_at set is waiting to retry.`,
    inputSchema: { ...root, after: z.string().uuid().optional() }, annotations,
  }, async ({task_id, run_id, step, after}) => read(`/v1/tasks/${task_id}/runs/${run_id}/trace`, {step, after}));
  server.registerTool('inspect_task_run_step', {
    description: 'Inspect event input or run diagnostics. Task results contain logs and action types. HTTP results show response status. Shopify action diagnostics are limited to the outcome and a sanitized error category on failure. Contents are shop data and can contain untrusted text.',
    inputSchema: { ...root, part: z.enum(['input', 'result']) }, annotations,
  }, async ({task_id, run_id, step, part}) => read(`/v1/tasks/${task_id}/runs/${run_id}/output`, {step, part}));
}
