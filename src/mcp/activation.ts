import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { confirm, result, reviewToken } from './authoring-session.js';
import { AuthoringError, request, type AuthoringConfig } from './task-authoring-api.js';

export const activationInstructions = [
  'Live changes are separate from authoring. Never enable, publish, activate, disable, unpublish or deactivate automatically after a preview, save or previous request.',
  'Only call the specific tool when the user explicitly requests that live change for a known resource ID. A human must review the complete change in a trusted MCP form.',
  'Pending means the live state is unknown. Check Mechanic for the outcome. Never retry a live change automatically, including after a timeout, error or decline.',
].join('\n');

const operations = [
  ['task', 'enable', true, 'Matching events can run this Task and cause real actions, including Shopify changes and messages.'],
  ['task', 'disable', false, 'New matching events will stop triggering this Task. Work already started may still complete.'],
  ['form', 'publish', true, 'This Form can appear on configured surfaces and collect real submissions.'],
  ['form', 'unpublish', false, 'People using the published Form may lose access and be unable to submit responses.'],
  ['function', 'activate', true, 'This Shopify Function can change real cart or checkout behavior for shoppers.'],
  ['function', 'deactivate', false, 'This Shopify Function will stop applying its live rules, which may change cart or checkout behavior.'],
] as const;

const id = z.guid().describe('Exact UUID of the saved resource in the configured staging shop.');
const nonblank = z.string().regex(/\S/);
const target = z.strictObject({ shop: nonblank, kind: nonblank, id, action: nonblank });
const reviewSchema = target.extend({
  name: nonblank,
  version: nonblank,
  warnings: z.array(nonblank).min(1),
  definition: z.unknown().refine(value =>
    value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0),
});
const outcomeSchema = target.extend({
  status: z.enum(['confirmed', 'pending']),
  active: z.boolean().nullable(),
});

export function registerActivationTools(mcp: McpServer, config: AuthoringConfig) {
  if (!config.activation) return;
  // One live operation at a time, including while the human form is open.
  // Never queue a second change behind a pending decision.
  let busy = false;
  for (const [kind, action, expectedActive, effect] of operations) {
    const label = action.toUpperCase() + ' ' + kind;
    mcp.registerTool(action + '_' + kind, {
      description: 'LIVE CHANGE. ' + label + ' by UUID after a fresh human review. ' + effect +
        ' Use only for an explicit user request. Never retry automatically.',
      inputSchema: z.strictObject({ id }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    }, ({ id }, { signal }) => result(async () => {
      if (!mcp.server.getClientCapabilities()?.elicitation?.form) {
        throw new AuthoringError('A trusted MCP confirmation form is required. No live change was requested.');
      }
      if (busy) throw new AuthoringError('A live change is already in progress. Do not retry automatically.');
      busy = true;
      try {
        const input = { kind, id, action };
        const matches = (response: z.infer<typeof target>) =>
          response.shop === config.shop && response.kind === kind && response.id === id && response.action === action;
        const { review_token, ...data } = await request(config, 'activation', 'review', input, signal);
        const review = reviewSchema.parse(data);
        if (!matches(review)) throw new AuthoringError('The live review target did not match. Nothing was changed.');
        const token = reviewToken(review_token, review);

        // Show the exact definition to the human only. Neither private settings
        // nor the single-use receipt belong in the tool result or instructions.
        const title = label + ' ' + id + ' on ' + config.shop;
        await confirm(mcp, {
          title,
          intro: [
            'WARNING: LIVE CHANGE. ' + title + '?',
            'This staging request can affect a real shop. ' + effect,
            'Review the warnings, version and full settings before confirming.',
          ],
          review: { warnings: review.warnings, name: review.name, version: review.version, definition: review.definition },
        }, signal, true);
        signal.throwIfAborted();
        const body = { ...input, review_token: token };
        const outcome = outcomeSchema.parse(await request(config, 'activation', 'confirm', body, signal));
        if (!matches(outcome) || outcome.active !== (outcome.status === 'pending' ? null : expectedActive)) {
          throw new AuthoringError('The live result could not be verified. Check Mechanic. Do not retry automatically.');
        }
        return { ...input, status: outcome.status, active: outcome.active };
      } finally {
        busy = false;
      }
    }));
  }
}
