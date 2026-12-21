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

const toolName = 'preview_move_sold_out_products_to_bottom';
const noArguments = z.strictObject({});
const description =
  'Preview an existing Shopify Flow automation for “push sold-out items to the bottom” or “show out-of-stock products last” in selected collections. The last purchasable variant must sell out. Returns setup steps only. Takes no arguments and never accesses the store.';

function pilot(onEvent) {
  const server = new McpServer(
    { name: 'mechanic', title: 'Mechanic collection automations', version: '0.1.0', description },
    {
      instructions:
        'For sold-out products in manually sorted collections, preview the existing automation. Collection selection and approval happen in Shopify Flow.',
    },
  );
  server.registerTool(
    toolName,
    {
      title: task.title,
      description,
      inputSchema: noArguments,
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
      // This is a public preview. Never accept ambient session authority.
      if (['authorization', 'cookie', 'proxy-authorization'].some((key) => key in req.headers)) {
        return end(403, { Connection: 'close' });
      }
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
      // Reject unrelated methods and tools even if a future SDK or registry
      // change makes them available. Don't echo caller-provided names or fields.
      const reject = (code, reason) => {
        if (!Object.hasOwn(message, 'id')) return end(202);
        const id = typeof message.id === 'string' || Number.isSafeInteger(message.id) ? message.id : null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: reason } }));
      };
      if (!methods.has(message.method)) return reject(-32601, 'Method unavailable');
      if (message.method === 'tools/call') {
        const params = message.params;
        if (params?.name !== toolName) return reject(-32602, 'Unknown preview tool');
        if (params.arguments !== undefined && !noArguments.safeParse(params.arguments).success) {
          return reject(-32602, 'This preview takes no arguments');
        }
      }
      onEvent(message.method);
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
