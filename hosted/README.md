# Mechanic hosted MCP pilot

One read-only tool returns setup instructions for the sold-out placement action. The server has no shop session. It cannot check whether Flow or the pilot action is installed, select collections, create tasks or activate a workflow. Use only for testing. Shopify Admin handles the store selection and consent. The named action must be available in that installation.

## Which connection to use

Use the local stdio package for task search, writing and validation in a developer client. Use this separate HTTPS pilot only to preview the sold-out workflow from a remote client. Each client needs just one connection. Keep the local package off the network.

## Try it locally

Run in a local fish terminal from the repository root with Node 22 or later.

```fish
npm ci --ignore-scripts
npm run build
node --test hosted/server.test.mjs
./node_modules/.bin/eslint hosted/*.mjs
node hosted/start.mjs 127.0.0.1:8788
```

Use a Streamable HTTP client at `http://127.0.0.1:8788/mcp`. The regular package and `npm start` still use stdio. The hosted entry point is excluded from the npm package.

## Test through HTTPS

Run a dedicated TLS proxy on the same machine, forwarding only the pilot to loopback port 8788 with its original Host header. Disable traffic inspection and request logging. Do not forward any other local service. Replace the sample host with the assigned hostname in both terminals. Use no shop credentials.

In the first local fish terminal, stop the previous listener and run

```fish
node hosted/start.mjs pilot.example.com
```

In another local fish terminal, check the public endpoint before connecting Shell

```fish
env TEST_MCP_URL=https://pilot.example.com/mcp node --test --test-name-pattern=negotiate hosted/server.test.mjs
```

Connect in the test shop under Settings → Connections → Add custom MCP server. Ask Sidekick how to move products to the bottom of chosen collections as the last variant sells out. If it proposes building an app, ask it to check the connected read-only tools for an existing setup. A `plan` event indicates the handler ran. A connection or `tools/list` alone does not.

Use the current store's Settings → More in Admin. A generic Shopify Admin link can open a different store. Confirm the shop, then check for Shopify Flow and the named Mechanic action. Stop if either is missing. Reopen the original step on retries. A separate step can create a separate task. Task creation and activation require explicit merchant review in the app and Flow. The preview does not confirm a working trigger.

## Checking discovery

Start a fresh conversation for each test. Ask for a result without naming Mechanic, Shopify Flow or a connected tool. Try “Push sold-out items to the bottom of my collections” and “Can I keep out-of-stock products last without changing the order of everything else?” Count a first-turn success only when the handler runs and the answer describes the right setup. Check an unrelated request such as sorting a collection by price as a negative control. Record follow-up calls separately. Do not send real product names or grant shop access for this test.

## Scope and rollback

- Anonymous POST requests to `/mcp` only. No browser CORS, SSE listener, dynamic library refresh, package tools or user-supplied tool arguments. Events contain only fixed labels. A client-supplied Origin, if present, must match Shell. The endpoint rejects Cookie, Authorization and Proxy-Authorization headers. Anyone with the URL can request this public information. Origin checks do not identify a shop.
- One process accepts 32 connections, 8 KiB headers and 16 KiB JSON bodies. Its shared burst of 60 requests refills at one request per second. One client can exhaust this allowance. Apply per-client limits at a trusted edge before sharing more widely.
- No automatic deployment, new service secrets, database changes or persistent storage. The optional test URL affects only the test client. Run the preview as an isolated process with no shop tokens, privileged mounts or access to internal services. No outbound connections are needed at runtime. Any future shop access needs a separate authorization design.
- Remove the test connection in Shell. Stop the TLS proxy and listener. A workflow previously approved in Flow would continue independently. Turn off only the intended test workflow before removing any owned fixtures.
