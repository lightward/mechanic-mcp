import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const topicSchema = z.object({
  topic: z.string(),
  description: z.string(),
  liquid_variables: z.array(z.string()),
  shopify_access_scopes: z.array(z.string()),
  subscription_example: z.string(),
  delayed_subscription_example: z.string(),
  sample: z.json().nullable(),
  docs_url: z.string(),
});
const actionSchema = z.object({
  type: z.string(),
  default_syntax: z.string(),
  supports_preview: z.boolean(),
  docs_url: z.string(),
});

const reference = z.object({
  schema_version: z.literal(1),
  topics: z.array(topicSchema),
  actions: z.array(actionSchema),
}).parse(JSON.parse(readFileSync(new URL('../../vendor/authoring-reference.json', import.meta.url), 'utf8')));

const annotations = { readOnlyHint: true, openWorldHint: false };
function result(data: Record<string, unknown>) {
  return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}
function missing(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

export function registerReference(mcp: McpServer) {
  mcp.registerTool('list_event_topics', {
    description: 'List predefined Mechanic topics offline. Filter by domain or a partial topic. Excludes shop-specific user/ topics.',
    annotations,
    inputSchema: z.object({ source: z.string().max(64).optional(), query: z.string().max(120).optional() }).strict(),
    outputSchema: z.object({ topics: z.array(z.string()) }),
  }, async ({ source, query }) => result({
    topics: reference.topics.map(row => row.topic).filter(name =>
      (!source || name.split('/')[0] === source) && (!query || name.includes(query))),
  }));

  mcp.registerTool('get_event_topic', {
    description: 'Look up one predefined event topic, Liquid variables, subscription examples, trigger scopes and optional fictional event.data. A null sample means unavailable.',
    annotations,
    inputSchema: z.object({ topic: z.string().min(1).max(160) }).strict(),
    outputSchema: topicSchema,
  }, async ({ topic }) => {
    const row = reference.topics.find(entry => entry.topic === topic);
    return row ? result(row) : missing('Unknown predefined topic. Try list_event_topics.');
  });

  mcp.registerTool('list_action_types', {
    description: 'List registered Mechanic action types offline.',
    annotations,
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ actions: z.array(z.string()) }),
  }, async () => result({ actions: reference.actions.map(row => row.type) }));

  mcp.registerTool('get_action_type', {
    description: 'Get the Task editor starter syntax, preview support and documentation for a Mechanic action type. No action is run.',
    annotations,
    inputSchema: z.object({ type: z.string().min(1).max(80) }).strict(),
    outputSchema: actionSchema,
  }, async ({ type }) => {
    const row = reference.actions.find(entry => entry.type === type);
    return row ? result(row) : missing('Unknown action type. Try list_action_types.');
  });
}
