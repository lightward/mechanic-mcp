import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

// Read only the pinned skill shipped with this server. A requested section
// selects an entry in memory and is never used as a path.
const artifact = new URL('../../vendor/mechanic-task-writer.json', import.meta.url);
const metadata = z.object({
  name: z.literal('mechanic-task-writer'),
  version: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const { core, guide, references, ...release } = metadata.extend({
  core: z.string().min(1),
  guide: z.string().min(1),
  references: z.record(z.string(), z.string().min(1)),
}).parse(JSON.parse(readFileSync(artifact, 'utf8')));

const filenames = Object.keys(references).sort();
const payload = {
  name: release.name, version: release.version, core, guide,
  references: Object.fromEntries(filenames.map(key => [key, references[key]])),
};
if (createHash('sha256').update(JSON.stringify(payload)).digest('hex') !== release.sha256) {
  throw new Error('Task writer bundle checksum mismatch.');
}
const sectionName = z.enum(['core', 'guide', ...filenames]);
const title = `${release.name} ${release.version} (SHA-256 ${release.sha256})`;
export const taskWritingInstructions = [
  title,
  core,
  'Use get_task_writing_guide for the full Task skill or a specific reference when needed.',
].join('\n');

export function registerTaskWritingGuide(mcp: McpServer) {
  mcp.registerTool(
    'get_task_writing_guide',
    {
      description: 'Read the shared Mechanic Task writing skill offline. Omit section for the full guide, or choose core or one reference filename.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({ section: sectionName.optional() }).strict(),
      outputSchema: metadata.extend({
        section: sectionName,
        instructions: z.string(),
        references: z.array(z.string()),
      }),
    },
    async ({ section = 'guide' }) => {
      const instructions = section === 'guide' ? guide : section === 'core' ? core : references[section];
      return {
        content: [{ type: 'text', text: `${title} · ${section}\n\n${instructions}` }],
        structuredContent: { ...release, section, instructions, references: filenames },
      };
    },
  );
}
