import { registerGettingStarted } from './getting-started.js';
import { registerReview } from './review.js';
import { registerReference } from './reference.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { WriterSource } from '../core/writers.js';
import type { DataStore } from '../core/engine.js';
import { searchStoreAdvanced } from '../core/engine.js';
import {
  searchInputSchema,
  searchResponseSchema,
  taskIdSchema,
  taskDetailSchema,
  docIdSchema,
  docDetailSchema,
  similarTasksInputSchema,
  similarTasksResponseSchema,
} from '../schemas.js';
import type { RecordItem, SearchHit } from '../types.js';
import { ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { portableInstructions, registerPortableAuthoring } from './portable-authoring.js';
import { registerAutomationAccess, type automationConfig } from './automation-access.js';
import { registerTaskWritingGuide, taskWritingInstructions } from './task-writing-guide.js';
import { activationInstructions, registerActivationTools } from './activation.js';
import { authoringInstructions, registerAuthoringTools } from './task-authoring.js';
import type { AuthoringConfig } from './task-authoring-api.js';
import { encodeUri, decodeUri } from '../util/uri.js';

/**
 * JSON Schema dialect the MCP spec (and strict clients such as Claude Desktop)
 * require for tool schemas.
 */
const JSON_SCHEMA_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

/**
 * Rewrites a draft-07 JSON Schema produced by the MCP SDK into 2020-12.
 *
 * The SDK (>=1.24.0) always serialises tool schemas with `target: 'draft-7'` --
 * it never forwards a target to the Zod-to-JSON-Schema converter -- so schemas
 * are emitted as draft-07 regardless of whether they were declared with Zod v3
 * or v4. Claude Desktop rejects any tool whose outputSchema declares an
 * unsupported dialect, silently dropping the tool. Upgrading Zod alone does not
 * fix this; the dialect has to be corrected on the way out.
 *
 * The two structural differences that matter for the schemas used here:
 *   - `definitions` was renamed to `$defs`
 *   - `#/definitions/...` refs must be repointed at `#/$defs/...`
 */
function toJsonSchema2020(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(toJsonSchema2020);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === '$schema') {
      continue; // re-added at the root below
    }
    if (key === 'definitions') {
      out.$defs = toJsonSchema2020(value);
      continue;
    }
    if (key === '$ref' && typeof value === 'string') {
      out.$ref = value.replace(/^#\/definitions\//, '#/$defs/');
      continue;
    }
    out[key] = toJsonSchema2020(value);
  }
  return out;
}

function withDialect2020(schema: unknown): unknown {
  const converted = toJsonSchema2020(schema) as Record<string, unknown>;
  return { $schema: JSON_SCHEMA_2020_12, ...converted };
}

export interface McpServerOptions {
  getStore: () => DataStore;
  refresh: () => Promise<string>;
  writers?: WriterSource;
  onDocsChanged?: (fn: () => void) => void;
  port?: number;
  authoring?: AuthoringConfig;
  reviewShop?: string;
  automationAccess?: ReturnType<typeof automationConfig>;
}

export async function startMcpServer(options: McpServerOptions): Promise<() => Promise<void>> {
  const { getStore, refresh } = options;

  const mcp = new McpServer(
    {
      name: 'mechanic-mcp',
      version: '0.5.0',
    },
    {
      capabilities: {
        resources: { listChanged: true },
        tools: {},
        prompts: {},
      },
      instructions: [
        'Help developers write and customize Mechanic Tasks in Liquid, Forms and Shopify Functions.',
        'Use search_tasks for task library queries; use search_docs for Mechanic docs. Use get_task for tasks only, get_doc or resources/read for docs.',
        'Inputs: query (required); limit<=50; offset>=0; fuzzyMaxEdits<=2; fuzzyMaxCandidates<=5.',
        'Docs are resources; tasks are tools. Resource URIs are percent-encoded from list_resources.',
        'Always use public URLs: tasks.mechanic.dev/{handle} for tasks, learn.mechanic.dev/{path} for docs. Never cite local repo paths or .md filenames.',
        'Prefer Shopify GraphQL in code examples; REST is deprecated in Mechanic tasks.',
        'Recommend existing library tasks first; build new only if no close match.',
        'For library task code, return subscriptions + script/JS (relevant bits), not full JSON; include the public task URL.',
        'Use get_event_topic and get_action_type for syntax and fictional samples. The get-started-mechanic prompt requires no credentials.',
        ...(options.reviewShop
          ? ['Review tools are configured for ' + options.reviewShop + '. Ask before requesting access. Only the person in Shopify can approve. For repeated tests or following one workflow, use a development session.']
          : []),
        portableInstructions,
        taskWritingInstructions,
        ...(options.authoring ? [authoringInstructions] : []),
        ...(options.authoring?.activation ? [activationInstructions] : []),
      ].join('\n'),
    },
  );

  registerTaskWritingGuide(mcp, options.writers);
  registerPortableAuthoring(mcp, options.writers);
  options.writers?.onChange(() => mcp.sendToolListChanged());
  registerReference(mcp);
  registerGettingStarted(mcp, options.reviewShop);
  if (options.reviewShop) registerReview(mcp, options.reviewShop);
  if (options.automationAccess) registerAutomationAccess(mcp, options.automationAccess);
  if (options.authoring) registerAuthoringTools(mcp, options.authoring);
  if (options.authoring?.activation) registerActivationTools(mcp, options.authoring);

  // Tool: search_tasks (tasks only)
  mcp.registerTool(
    'search_tasks',
    {
      description: 'Search Mechanic tasks',
      inputSchema: searchInputSchema.omit({ scope: true }),
      outputSchema: searchResponseSchema,
    },
    async (input) => {
      const hits: SearchHit[] = searchStoreAdvanced(getStore(), {
        query: input.query,
        kind: 'task',
        limit: input.limit,
        offset: input.offset,
        fuzzy: input.fuzzy,
        fuzzyMaxEdits: input.fuzzyMaxEdits,
        fuzzyMaxCandidates: input.fuzzyMaxCandidates,
        tags: input.tags,
        subscriptions: input.subscriptions,
      });
      const hitsWithUrl = hits.map((hit) => ({
        ...hit,
        url: `https://tasks.mechanic.dev/${hit.id.replace(/^task:/, '')}`,
        subscriptions: getStore()
          .records.filter((r) => r.id === hit.id && r.kind === 'task')
          .flatMap((r) => ('events' in r ? r.events : [])),
        subscriptions_template: getStore()
          .records.filter((r) => r.id === hit.id && r.kind === 'task')
          .map((r) => ('subscriptions_template' in r ? (r as any).subscriptions_template : undefined))
          .find(Boolean),
        options: getStore()
          .records.filter((r) => r.id === hit.id && r.kind === 'task')
          .map((r) => ('options' in r ? r.options : undefined))
          .find(Boolean),
      }));

      const nextOffset = hits.length === input.limit ? input.offset + input.limit : undefined;

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                items: hitsWithUrl,
                nextOffset,
              },
              null,
              2,
            ),
          },
        ],
        structuredContent: {
          items: hitsWithUrl,
          nextOffset,
        },
      };
    },
  );

  // Tool: search_docs (docs only)
  mcp.registerTool(
    'search_docs',
    {
      description: 'Search the Mechanic documentation for tasks, Forms, Functions, and the platform',
      inputSchema: searchInputSchema.omit({ scope: true }),
      outputSchema: searchResponseSchema,
    },
    async (input) => {
      const hits: SearchHit[] = searchStoreAdvanced(getStore(), {
        query: input.query,
        kind: 'doc',
        limit: input.limit,
        offset: input.offset,
        fuzzy: input.fuzzy,
        fuzzyMaxEdits: input.fuzzyMaxEdits,
        fuzzyMaxCandidates: input.fuzzyMaxCandidates,
        tags: input.tags,
        subscriptions: input.subscriptions,
      });
      const hitsWithUrl = hits.map((hit) => ({
        ...hit,
        url: hit.path,
        sourceUrl: hit.path,
      }));

      const nextOffset = hits.length === input.limit ? input.offset + input.limit : undefined;

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                items: hitsWithUrl,
                nextOffset,
              },
              null,
              2,
            ),
          },
        ],
        structuredContent: {
          items: hitsWithUrl,
          nextOffset,
        },
      };
    },
  );

  // Tool: get_task (full payload)
  mcp.registerTool(
    'get_task',
    {
      description: 'Tasks only: fetch by handle/id with full payload (script, options, subscriptions).',
      inputSchema: z.object({ id: taskIdSchema }),
      outputSchema: taskDetailSchema,
    },
    async (input) => {
      const normalizedId = input.id.startsWith('task:') ? input.id : `task:${input.id}`;
      const record = getStore().records.find((r) => r.id === normalizedId);
      if (!record || record.kind !== 'task') {
        return {
          content: [{ type: 'text', text: `Task not found or not a task: ${input.id}` }],
          isError: true,
          structuredContent: undefined,
        };
      }

      const handle = record.slug || record.id.replace(/^task:/, '');
      const url = `https://tasks.mechanic.dev/${handle}`;
      const subscriptions = record.events || [];

      // The task JSON isn't stored wholesale; we surface what we have
      const detail = {
        id: record.id,
        handle,
        name: record.title,
        tags: record.tags,
        url,
        subscriptions,
        subscriptions_template: record.subscriptions_template,
        options: record.options,
        script: record.script,
        online_store_javascript: record.online_store_javascript || undefined,
        order_status_javascript: record.order_status_javascript || undefined,
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(detail, null, 2) }],
        structuredContent: taskDetailSchema.parse(detail),
      };
    },
  );

  // Tool: similar_tasks
  mcp.registerTool(
    'similar_tasks',
    {
      description: 'Find similar tasks by tags/subscriptions/title content.',
      inputSchema: similarTasksInputSchema,
      outputSchema: similarTasksResponseSchema,
    },
    async (input) => {
      const allTasks = getStore().records.filter((r) => r.kind === 'task');
      const target = allTasks.find((r) => r.id === input.handle || r.id === `task:${input.handle}` || r.slug === input.handle);
      if (!target) {
        return {
          content: [{ type: 'text', text: `Task not found: ${input.handle}` }],
          structuredContent: undefined,
        };
      }

      const targetTags = new Set((target.tags || []).map((t) => t.toLowerCase()));
      const targetSubs = new Set((target.events || []).map((s) => s.toLowerCase()));
      const targetTitle = target.title.toLowerCase();

      const scored: Array<{ r: RecordItem; score: number }> = [];

      allTasks.forEach((r) => {
        if (r.id === target.id) return;
        let score = 0;
        const tagsLower = (r.tags || []).map((t) => t.toLowerCase());
        tagsLower.forEach((t) => {
          if (targetTags.has(t)) score += 2;
        });
        const subsLower = (r.events || []).map((s) => s.toLowerCase());
        subsLower.forEach((s) => {
          if (targetSubs.has(s)) score += 1;
        });
        if (targetTitle && r.title.toLowerCase().includes(targetTitle.split(' ')[0] || '')) {
          score += 0.5;
        }
        if (score > 0) {
          scored.push({ r, score });
        }
      });

      scored.sort((a, b) => b.score - a.score);
      const top = scored.slice(0, input.limit).map(({ r }) => {
        const handle = (r as any).slug || r.id.replace(/^task:/, '');
        return {
          id: r.id,
          kind: r.kind,
          title: r.title,
          path: r.path,
          url: `https://tasks.mechanic.dev/${handle}`,
          snippet: r.kind === 'task' ? (r as any).summary || '' : '',
          tags: r.tags,
          score: 0,
        };
      });

      return {
        content: [{ type: 'text', text: JSON.stringify({ items: top }, null, 2) }],
        structuredContent: { items: top },
      };
    },
  );

  // Tool: get_doc (docs only)
  mcp.registerTool(
    'get_doc',
    {
      description: 'Docs only: fetch by id/path (use search_docs to find ids).',
      inputSchema: z.object({ id: docIdSchema }),
      outputSchema: docDetailSchema,
    },
    async (input) => {
      const normalizedId = input.id.startsWith('doc:') ? input.id : `doc:${input.id}`;
      const record = getStore().records.find((r) => r.id === normalizedId);
      if (!record || record.kind !== 'doc') {
        return {
          content: [{ type: 'text', text: `Doc not found or not a doc: ${input.id}` }],
          isError: true,
          structuredContent: undefined,
        };
      }
      const detail = {
        id: record.id,
        title: record.title,
        path: record.path,
        url: record.sourceUrl,
        content: record.content,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(detail, null, 2) }],
        structuredContent: docDetailSchema.parse(detail),
      };
    },
  );

  // Resolve the live catalog for both operations, including added and retired guides.
  mcp.server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: getStore().records.filter(r => r.kind === 'doc').map(doc => ({
      uri: 'mechanic-docs://' + encodeUri(doc.id), name: doc.title,
      description: doc.path, mimeType: 'text/markdown',
    })),
  }));
  mcp.server.setRequestHandler(ReadResourceRequestSchema, async ({ params: { uri } }) => {
    const prefix = 'mechanic-docs://';
    const id = uri.startsWith(prefix) ? decodeUri(uri.slice(prefix.length)) : '';
    const record = getStore().records.find(r => r.kind === 'doc' && r.id === id);
    if (!record) throw new McpError(ErrorCode.InvalidParams, 'Unknown guide');
    return { contents: [{ uri, mimeType: 'text/markdown', text: record.content }] };
  });
  options.onDocsChanged?.(() => {
    if (mcp.server.getClientVersion()) void mcp.server.sendResourceListChanged().catch(() => {});
  });

  // Tool: refresh_index
  mcp.registerTool(
    'refresh_index',
    {
      description: 'Check Learn, library Tasks, writing guides and starters now. Reports each source and keeps local data on failure.',
      inputSchema: z.object({}),
    },
    async () => {
      return { content: [{ type: 'text', text: await refresh() }] };
    },
  );

  // Correct the JSON Schema dialect of every tool schema on the way out.
  //
  // The SDK owns the tools/list handler, so we replace it with a wrapper that
  // delegates to the original and rewrites the emitted schemas. Delegating
  // (rather than rebuilding the list) keeps tool discovery -- enabled flags,
  // titles, annotations, pagination -- entirely in the SDK's hands.
  //
  // Reaching for the registered handler is the only way to delegate: the SDK
  // exposes no public accessor. If a future SDK stops registering it under this
  // key, we log and leave the SDK's own handler in place; tools would then
  // advertise draft-07 again (the pre-fix behaviour) rather than the server
  // failing to start. test:smoke-dialect catches that on any SDK bump.
  const sdkListTools = (
    mcp.server as unknown as {
      _requestHandlers?: Map<string, (request: unknown, extra: unknown) => Promise<unknown>>;
    }
  )._requestHandlers?.get('tools/list');

  if (!sdkListTools) {
    console.error(
      'WARNING: could not wrap the MCP SDK tools/list handler; tool schemas will ' +
        'be advertised as draft-07 and strict clients may reject them.',
    );
  } else {
    mcp.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
      const result = (await sdkListTools(request, extra)) as {
        tools: Array<Record<string, unknown>>;
      };
      return {
        ...result,
        tools: result.tools.map((tool) => ({
          ...tool,
          ...(tool.inputSchema ? { inputSchema: withDialect2020(tool.inputSchema) } : {}),
          ...(tool.outputSchema ? { outputSchema: withDialect2020(tool.outputSchema) } : {}),
        })),
      };
    });
  }

  const transport = new StdioServerTransport();
  await mcp.connect(transport);

  const currentStore = getStore();
  const docCount = currentStore.records.filter((item: RecordItem) => item.kind === 'doc').length;
  const taskCount = currentStore.records.filter((item: RecordItem) => item.kind === 'task').length;

  console.error(`MCP server ready (docs=${docCount}, tasks=${taskCount}) on stdio`);

  return async () => {
    await mcp.close();
    transport.close();
    console.error('MCP server stopped.');
  };
}
