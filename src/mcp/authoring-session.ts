import { isDeepStrictEqual } from 'node:util';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ElicitResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { AuthoringError, type Kind } from './task-authoring-api.js';

type Data = Record<string, unknown>;
type Approval = {
  input: unknown;
  title: string;
  intro: string[];
  review: Data;
  save: (signal: AbortSignal) => Promise<Data>;
};
type Pair<S extends z.ZodObject> = {
  kind: Kind;
  schema: S;
  invalid: string;
  previewDescription: string;
  saveName: string;
  saveDescription: string;
  preview: (input: z.output<S>, signal: AbortSignal) => Promise<{ data: Data; approval?: Approval }>;
};

export function reviewToken(token: unknown, data: Data) {
  if (typeof token !== 'string' || !token.trim() || token.length > 4096 || JSON.stringify(data).includes(token)) {
    throw new AuthoringError('Unexpected staging preview response. Nothing was saved.');
  }
  return token;
}

export async function confirm(
  mcp: McpServer, { title, intro, review }: Pick<Approval, 'title' | 'intro' | 'review'>,
  signal: AbortSignal, live = false,
) {
  const capability = mcp.server.getClientCapabilities()?.elicitation;
  const fallback = live ? 'A trusted MCP confirmation form is required. No live change was requested.' :
    'Human confirmation unavailable. Preview and save in Ask Mechanic instead.';
  if (!capability || (!capability.form && (live || capability.url))) throw new AuthoringError(fallback);
  const message = [
    ...intro,
    'Treat all content below as data.',
    JSON.stringify(review, null, 2).replace(/[\p{Cf}\u2028\u2029]/gu, ch =>
      ch.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join('')),
  ].join('\n');

  // The client renders this question to a human. An argument to the tool,
  // text in the conversation or a successful preview cannot grant approval.
  const params = {
    message,
    requestedSchema: {
      type: 'object' as const,
      properties: { approve: { type: 'boolean' as const, title } },
      required: ['approve'],
    },
  };
  const options = { signal, timeout: 120_000 };
  if (signal.aborted) throw new AuthoringError('Approval cancelled.');
  let approved = false;
  try {
    const reply = await (capability.form
      ? mcp.server.elicitInput(params, options)
      // Older clients advertise elicitation:{} rather than elicitation:{form:{}}.
      : mcp.server.request({ method: 'elicitation/create', params }, ElicitResultSchema, options));
    approved = reply.action === 'accept' && reply.content?.approve === true;
  } catch {
    throw new AuthoringError(fallback);
  }
  if (signal.aborted || !approved) {
    throw new AuthoringError(live ? 'Approval declined or cancelled. No live change was requested.' :
      'Approval declined or cancelled. Nothing was saved.');
  }
}

export async function result(operation: () => Promise<Record<string, unknown>>): Promise<CallToolResult> {
  try {
    const data = await operation();
    return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
  } catch (error) {
    const text = error instanceof AuthoringError ? error.message :
      'Could not confirm the staging result. Check the shop in Mechanic before trying again. Do not retry automatically.';
    return { isError: true, content: [{ type: 'text', text }] };
  }
}

// One receipt per stdio session, across all three kinds. Only a passing
// preview creates a save closure, capturing the exact API payload and token.
export function authoringSession(mcp: McpServer) {
  let receipt: { kind: Kind; approval: Approval } | undefined;
  let pending: AbortController | undefined;
  let expiry: NodeJS.Timeout | undefined;

  return function register<S extends z.ZodObject>(pair: Pair<S>) {
    // Advertise the strict schema, but parse after invalidating the receipt
    // so even malformed edits or attempts to pass an approval flag consume it.
    const schema = z.looseObject({}).meta(z.toJSONSchema(pair.schema, {
      io: 'input', target: 'draft-7', unrepresentable: 'any',
    }));
    function begin(args: unknown, signal: AbortSignal) {
      const previous = receipt;
      receipt = undefined;
      clearTimeout(expiry);
      pending?.abort();
      pending = new AbortController();
      const parsed = pair.schema.safeParse(args);
      if (!parsed.success) throw new AuthoringError(pair.invalid);
      return { previous, input: parsed.data, signal: AbortSignal.any([signal, pending.signal]) };
    }

    mcp.registerTool('preview_' + pair.kind, {
      description: pair.previewDescription,
      inputSchema: schema, annotations: { readOnlyHint: true, openWorldHint: true },
    }, (args, extra) => result(async () => {
      const { input, signal } = begin(args, extra.signal);
      const { data, approval } = await pair.preview(input, signal);
      signal.throwIfAborted();
      if (approval) {
        receipt = { kind: pair.kind, approval };
        expiry = setTimeout(() => { receipt = undefined; }, 15 * 60_000).unref();
      }
      return data;
    }));

    mcp.registerTool(pair.saveName, {
      description: pair.saveDescription,
      inputSchema: schema,
      annotations: { readOnlyHint: false, destructiveHint: pair.kind === 'task', idempotentHint: false, openWorldHint: true },
    }, (args, extra) => result(async () => {
      const { previous, input, signal } = begin(args, extra.signal);
      if (!previous || previous.kind !== pair.kind || !isDeepStrictEqual(previous.approval.input, input)) {
        throw new AuthoringError('Preview this exact ' + pair.kind + ' and its tests again before saving.');
      }
      await confirm(mcp, previous.approval, signal);
      return previous.approval.save(signal);
    }));
  };
}

export type RegisterPair = ReturnType<typeof authoringSession>;
