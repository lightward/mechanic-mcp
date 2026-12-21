import { strict as assert } from 'node:assert';
import { docDetailSchema, searchResponseSchema } from '../schemas.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function main() {
  const client = new Client({ name: 'doc-resource-smoke', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'], env: { MECHANIC_OFFLINE: '1', MECHANIC_DATA_PATH: 'dist/data' } }));
  try {
    const result = await client.callTool({ name: 'search_docs', arguments: { query: 'Functions' } });
    assert(!result.isError);
    const hits = searchResponseSchema.parse(result.structuredContent).items;
    assert(hits.length > 0);
    for (const hit of hits) {
      assert(hit.url);
      const url = new URL(hit.url);
      assert.equal(url.origin, 'https://learn.mechanic.dev');
      assert(!url.pathname.includes('://') && !url.pathname.endsWith('.md'));
      assert.equal(hit.sourceUrl, hit.url);
    }
    const guide = await client.callTool({ name: 'get_doc', arguments: { id: 'doc:core/functions.md' } });
    const detail = docDetailSchema.parse(guide.structuredContent);
    assert.equal(detail.url, 'https://learn.mechanic.dev/core/functions');
    assert.match(detail.content, /Functions are included in your Mechanic subscription/);
    const getDoc = async (id: string) => {
      const response = await client.callTool({ name: 'get_doc', arguments: { id } });
      assert(!response.isError);
      return docDetailSchema.parse(response.structuredContent);
    };
    const events = await client.callTool({ name: 'search_docs', arguments: { query: 'ShopifyQL events', limit: 10 } });
    const reportId = 'doc:platform/events/shopifyql.md';
    assert(searchResponseSchema.parse(events.structuredContent).items.some(({ id }) => id === reportId));
    const report = await getDoc(reportId);
    assert.match(report.content, /previous_value/);
    assert.match(report.content, /read_reports/);
    for (const id of ['doc:platform/webhooks.md', 'doc:platform/shopify/custom-webhooks.md']) {
      const webhook = await getDoc(id);
      assert.match(webhook.content, /Add subscription/);
      assert.match(webhook.content, /Add to task/);
    }

    const dpa = await getDoc('doc:platform/policies/dpa.md');
    assert.equal(dpa.url, 'https://learn.mechanic.dev/platform/policies/dpa');
    assert.match(dpa.content, /Anthropic/);
    assert.match(dpa.content, /Cloudflare/);
    assert.doesNotMatch(dpa.content, /GitBook/i);

    for (const route of ['core/tasks/previews', 'core/actions/email']) {
      const doc = await getDoc(`doc:${route}.md`);
      assert.equal(doc.url, `https://learn.mechanic.dev/${route}`);
      assert.match(doc.content, /Expand preview[\s\S]*Send a copy[\s\S]*real email[\s\S]*without attachments/);
    }
    const preview = await client.callTool({ name: 'search_docs', arguments: { query: 'email preview send a copy', limit: 10 } });
    const pages = searchResponseSchema.parse(preview.structuredContent).items;
    assert(pages.some(({ id }) => id === 'doc:core/tasks/previews.md' || id === 'doc:core/actions/email.md'));
    console.log('Verified live-format links, Functions, the DPA and email preview guidance.');
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
