import { bundledWriters, type WriterSource } from '../core/writers.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

const metadata = z.object({
  name: z.literal('mechanic-task-writer'),
  version: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
// Keep the server's initial instructions under package release control.
const { name, version, sha256, core } = bundledWriters.task;
export const taskWritingInstructions = [
  `Bundled baseline: ${name} ${version} (SHA-256 ${sha256})`,
  core,
  'Use get_task_writing_guide for current Task instructions and references before authoring.',
].join('\n');

export function registerTaskWritingGuide(mcp: McpServer, writers?: WriterSource) {
  const read = () => (writers?.get() ?? bundledWriters).task;
  const schema = () => z.object({
    section: z.enum(['core', 'guide', ...Object.keys(read().references)]).optional(),
  }).strict();
  const tool = mcp.registerTool(
    'get_task_writing_guide',
    {
      description: 'Read the current local Mechanic Task writing skill. Omit section for the full guide, or choose core or one reference filename. Use shopify-watch-fields.md for Shopify field changes.',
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
