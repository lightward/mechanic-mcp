import { bundledWriters, type WriterSource } from '../core/writers.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

const metadata = z.object({
  name: z.literal('mechanic-task-writer'),
  version: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
// Clients keep the startup text for the session. The guide can change while it runs.
export const taskWritingInstructions =
  'Before writing, editing or debugging a Mechanic Task, call get_task_writing_guide with {"section":"core"}. ' +
  'Consult the current skill and load relevant references by filename.';

export function registerTaskWritingGuide(mcp: McpServer, writers?: WriterSource) {
  const read = () => (writers?.get() ?? bundledWriters).task;
  const schema = () => z.object({
    section: z.enum(['core', 'guide', ...Object.keys(read().references)]).optional(),
  }).strict();
  const tool = mcp.registerTool(
    'get_task_writing_guide',
    {
      description: 'Read the latest verified Mechanic Task writing skill. Start with core, request a reference by filename or omit section for the full guide. Use shop-events.md for ShopifyQL events and custom webhook setup.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: schema(),
      outputSchema: metadata.extend({
        section: z.string(),
        instructions: z.string(),
        references: z.array(z.string()),
      }),
    },
    async ({ section = 'guide' }) => {
      const { core, guide, references, ...release } = read();
      if (section !== 'guide' && section !== 'core' && !Object.hasOwn(references, section))
        throw Error('Unknown Task reference');
      const filenames = Object.keys(references);
      const title = `${release.name} ${release.version} (SHA-256 ${release.sha256})`;
      const instructions = section === 'guide' ? guide : section === 'core' ? core : references[section];
      return {
        content: [{ type: 'text', text: `${title} · ${section}\n\n${instructions}` }],
        structuredContent: { ...release, section, instructions, references: filenames },
      };
    },
  );
  writers?.onChange(() => { tool.inputSchema = schema(); });
}
