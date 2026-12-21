import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { taskRecord } from '../dist/core/tasks.js';

// Only reviewed metadata from the Flow starter. Never import stdio's tool
// registry, credentials, dynamic catalog, task scripts or local resources.
const task = taskRecord('move-sold-out-products-to-the-bottom-of-collections', {
  name: 'Move sold-out products to the bottom of collections',
  subscriptions: ['user/flow/move_sold_out_products'],
  tags: ['Collections', 'Inventory', 'Shopify Flow'],
});
const setup = [
  'Preview only. Nothing has been created or turned on. Requires the Mechanic pilot action in Shopify Flow.',
  'When the last purchasable variant sells out, move just that product to the end of the selected collections. Keep the other products in order. Skip products that can still sell at zero inventory. Restocking does not move them back up.',
  '1. Open Shopify Admin for this store from the Shell store menu → Settings → More in Admin. Confirm the store name, then choose Apps → Flow. Avoid generic Admin links that may open a different store. If Flow is missing, stop. Reopen your existing workflow if you already started one.',
  '2. For a new workflow, choose Create workflow → Product variant out of stock → Action → Mechanic → ' +
    task.title +
    '. If that action is missing, stop. Importing a library task alone will not connect the trigger.',
  '3. In that step, choose manually sorted collections and review the selection and product editing access before saving. Saving creates or updates an editable task in Mechanic, even in a draft.',
  '4. Review the workflow and turn it on in Flow only when ready. Skip any optional immediate moves to apply the rule only to future stockouts.',
].join('\n\n');

function pilot(onEvent) {
  const server = new McpServer({ name: 'mechanic', title: 'Mechanic', version: '0.1.0' });
  server.registerTool(
    'plan_sold_out_collection_automation',
    {
      title: task.title,
      description:
        'Use when a merchant asks to automatically move sold-out or out-of-stock products to the bottom of selected collections when the last purchasable variant sells out. Returns the exact Shopify Flow trigger and Mechanic action for merchant review. No store access. Choose collections in Flow.',
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => {
      onEvent('plan');
      return { content: [{ type: 'text', text: setup }] };
    },
  );
  return server;
}

const maxBytes = 16384;
const methods = new Set(['initialize', 'notifications/initialized', 'ping', 'tools/list', 'tools/call']);

// Single process behind a TLS proxy. One shared bucket also caps requests
// with spoofed proxy headers and has constant memory cost.
export function endpoint(host, onEvent = () => {}) {
  let remaining = 60;
  let last = performance.now();
  const http = createServer(
    {
      maxHeaderSize: 8192,
      requestTimeout: 10000,
      headersTimeout: 5000,
      connectionsCheckingInterval: 1000,
      keepAliveTimeout: 3000,
    },
    async (req, res) => {
      const end = (status, headers = {}) => res.writeHead(status, headers).end();
      res.setHeader('Cache-Control', 'no-store');
      const now = performance.now();
      remaining = Math.min(60, remaining + (now - last) / 1000);
      last = now;
      if (remaining < 1) return end(429, { 'Retry-After': '1' });
      remaining--;
      if (
        req.headers.host !== (host ?? '127.0.0.1:' + http.address().port) ||
        (req.headers.origin !== undefined && req.headers.origin !== 'https://shell.shopify.com')
      )
        return end(403);
      if (req.url !== '/mcp') return end(404);
      if (req.method !== 'POST') return end(405, { Allow: 'POST' });
      if (
        req.headers['content-encoding'] ||
        !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')
      )
        return end(415);
      if (Number(req.headers['content-length']) > maxBytes) return end(413, { Connection: 'close' });

      let message;
      try {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          bytes += chunk.length;
          if (bytes > maxBytes) return end(413, { Connection: 'close' });
          chunks.push(chunk);
        }
        message = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        return end(400);
      }
      if (!message || Array.isArray(message) || typeof message.method !== 'string') return end(400);
      onEvent(methods.has(message.method) ? message.method : 'other');
      const server = pilot(onEvent);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.once('close', () => {
        void server.close();
      });
      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, message);
      } catch {
        if (!res.headersSent) end(500);
        else res.destroy();
      }
    },
  );
  http.maxConnections = 32;
  http.setTimeout(12000);
  return http;
}
