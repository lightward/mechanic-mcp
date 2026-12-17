# mechanic-mcp

Mechanic MCP server for the task library and docs. Built for writing and customizing Mechanic tasks (Shopify automation app: https://apps.shopify.com/mechanic). Offline by default (bundled data), serving public URLs for tasks (https://tasks.mechanic.dev) and docs (https://learn.mechanic.dev).

## User guide
- Requirements: Node.js 18+, MCP-capable client (Cursor, Claude Desktop, Codex, Gemini CLI, etc.).
- What you can ask: find tasks; fetch task code (subscriptions + script/JS blocks); find docs; suggest similar tasks; get doc content; help writing or customizing Mechanic tasks.
- Setup (use `npx @lightward/mechanic-mcp@latest`):
  - Cursor:
    ```json
    {
      "mcpServers": {
        "mechanic-mcp": {
          "command": "npx",
          "args": ["-y", "@lightward/mechanic-mcp@latest"]
        }
      }
    }
    ```
  - Claude Desktop:
    ```json
    {
      "mcpServers": {
        "mechanic-mcp": {
          "command": "npx",
          "args": ["-y", "@lightward/mechanic-mcp@latest"]
        }
      }
    }
    ```
  - Codex (`~/.codex/config.toml`):
    ```toml
    [mcp_servers.mechanic-mcp]
    command = "npx"
    args = ["-y", "@lightward/mechanic-mcp@latest"]
    ```
  - Gemini CLI: same JSON as Cursor/Claude.
- Tools:
  - `search_tasks`: returns public URL, tags, subscriptions/subscriptions_template, options.
  - `search_docs`: returns public URL/sourceUrl.
  - `get_task` (tasks only): script + subscriptions + options + JS blocks; not full JSON.
  - `get_doc` (docs only): full markdown.
  - `similar_tasks`: related tasks by tags/subscriptions/title.
  - `refresh_index`: rebuild (not needed for packaged data).
- Usage notes: cite public URLs (no local paths/.md); prefer GraphQL in code; when sharing code, return subscriptions + script/JS (relevant bits), not full JSON.

## Task authoring on staging

The two authoring tools are off by default. To opt in, use a trusted MCP client with an interactive confirmation form, Node 22+ on macOS or Linux, an allowlisted staging shop, and this locally built candidate. Set these values for this MCP server only.

| Setting | Value |
| --- | --- |
| `MECHANIC_TASK_AUTHORING` | `staging` |
| `MECHANIC_SHOP_DOMAIN` | Exact lowercase domain, e.g. `example.myshopify.com` |
| `MECHANIC_API_TOKEN_FILE` | Absolute path to a regular file you own with mode `0600`, containing the staging API token |

Keep credentials out of prompts, repositories, command arguments and MCP configuration. The server verifies the token and shop before each authoring request, sends the shop header every time, and refuses redirects. Only `https://api-staging.mechanic.dev` is allowed for these calls. Remove `MECHANIC_TASK_AUTHORING` and restart to disable both tools. The documentation and library tools work without these settings.

Use a test shop and synthetic examples. The MCP client and model can see Task code, test inputs, options, previous settings, diagnostics and permissions. Keep customer data and secrets out of them. Use a client that shows the complete confirmation and requires a person to respond. A client that automatically accepts forms defeats this safeguard.

1. Call `preview_task` with `{ task }` for a new Task or `{ task, task_id }` to replace a disabled Task by UUID. Provide the entire Task including subscriptions, script, options and synthetic `preview_event_definitions`. Include `expected_actions` on every example. Use `{}` to assert no actions. Cover every subscription.
2. Compare the returned normalized Task with `before`. Review the script, settings, test results and detected permissions. Preview runs no actions. Preserve the examples during repairs and preview every edit.
3. Call `save_task_disabled` with the exact **returned** Task and the same optional ID. A person must confirm the full review in the client. Without a trusted form, repeat preview and review in Ask Mechanic. Neither tool can enable a Task.

The server keeps one review token in memory for this stdio session. It expires after 15 minutes and is bound to the same credential, shop, Task and review. It never goes to the model. A new preview, any save attempt (including decline), or restarting the server requires a fresh preview. No shared draft is stored.

For HTTP 409, refresh the Task and repeat preview and review. HTTP 422 means this shop has reached its saved task limit (100 by default, including disabled Tasks). Email team@usemechanic.com to request a higher limit. For HTTP 429, wait the indicated number of seconds. Writes are never automatically retried. Check the Task list after any uncertain save before trying again.

## For maintainers
- Bundled data: `dist/data/index.json.gz`, `records.json.gz`, `manifest.json` (users don’t need source repos).
- Regenerate (if needed):
  ```bash
  MECHANIC_DOCS_PATH=/path/to/mechanic-docs MECHANIC_TASKS_PATH=/path/to/mechanic-tasks npm run build:data
  npm run build
  ```
- After building, run `npm run test:smoke`, `npm run test:smoke-doc`, `npm run test:smoke-task`, `npm run test:smoke-dialect` and `npm run test:authoring`. The authoring test uses real MCP stdio with a synthetic credential and a loopback API.
- Publish: bump version, `npm publish` (use `--access public` for scoped packages).

## Env (optional)
- `MECHANIC_DATA_PATH` (default `dist/data`), `MECHANIC_DOCS_PATH`, `MECHANIC_TASKS_PATH`, repo URLs/branches, sync interval.

## Runtime
- Loads bundled index/records from `MECHANIC_DATA_PATH`; `refresh_index` rebuilds if you opt in. Stdio transport; TF-IDF search with fuzzy + pagination; no network calls for search/resources.
