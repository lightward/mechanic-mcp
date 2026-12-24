# mechanic-mcp

Version 0.4.2 supports rolling variant date windows in checkout validation. Set a fixed store date and sample variant dates to check both sides of midnight.

Version 0.4.1 adds variant metafield prices and per-unit reductions to Function validation and preview. Use a decimal field in shop currency. The same value of 10 on an 18 item sets the price to 10 with `price` and reduces the price to 8 with `fixed`.

Version 0.4.0 refreshes writing guides and Form and Function starters alongside Learn and the Task library. Upgrade and restart once. The bundled snapshot is still available without an internet connection. To prevent automatic public downloads, set `MECHANIC_OFFLINE=1` before starting the server.

The Form validator now checks inclusive earliest and latest dates on storefront Date fields and Short answers with a date check. Relative limits use the visitor’s local date. Forms using limits require storefront renderer v5.

The Form validator still supports product and variant metafields in dynamic headings, calendar validation in batch codes and inline confirmation links. Use the `gift-batch` Form guide example and verify the collection in the builder.

Mechanic MCP server for the task library and docs. Built for writing and customizing Mechanic tasks (Shopify automation app: https://apps.shopify.com/mechanic). Searches locally and returns public URLs for tasks (https://tasks.mechanic.dev) and docs (https://learn.mechanic.dev).

## User guide
- Requirements: Node.js (22.2 or newer recommended), MCP-capable client (Cursor, Claude Desktop, Codex, Gemini CLI, etc.).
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
  - `refresh_index`: check all three public sources now. Reports the revision or bundled fallback, update, failure or rate limit for each source.
- Usage notes: cite public URLs (no local paths/.md); prefer GraphQL in code; for library tasks, share the subscriptions and relevant script or JavaScript.

## Updating public content

The server starts with local data. It checks Learn, the [Task library](https://github.com/lightward/mechanic-tasks) and [Mechanic skills](https://github.com/lightward/mechanic-skills) in the background on startup and every five minutes. Allow one check interval after each source publishes, plus download time. Use `refresh_index` to check immediately. A running client sees new, edited and removed entries without restarting. An existing conversation can still contain earlier answers.

- Learn publishes Markdown with the site. MCP checks the revision and SHA-256 in the response to [docs-version.json](https://learn.mechanic.dev/docs-version.json) before accepting a new bundle.
- MCP checks the main commit at api.github.com and reads public Task JSON in memory from its matching archive at codeload.github.com. It never runs Task scripts or installs Tasks. GitHub may limit unauthenticated requests from shared networks.
- MCP checks the skills repository's main commit and downloads the matching archive from the same GitHub hosts. It checks the source fingerprint in `authoring-lock.json`, the writing guides, the installed schemas and the starter examples before switching the three guides together. New Form choices exclude legacy information blocks. You can still check saved definitions.
- Only guide text, Task references and Form and Function examples refresh. MCP never executes downloaded scripts. The server's initial instructions, validation engines and schemas still ship in the npm package. Install a newer MCP version for engine or schema changes. This updater does not change the CLI or installed skills.
- Update requests go to those hosts without prompts, searches, shop credentials or account data. As with any HTTPS request, the hosts see network metadata including your IP. Your AI client still sees tool arguments and results.
- A failed download keeps that source's last usable copy. Validated public data is cached in `$XDG_CACHE_HOME/mechanic-mcp/v1` (defaults to `~/.cache/mechanic-mcp/v1`). On a read-only filesystem updates last for the session. A missing or damaged cache falls back to the package.
- Set `MECHANIC_OFFLINE=1` to disable public downloads, including manual refresh. This does not disable separately enabled shop tools. The writing guides and local validators remain part of the package.

## Writing guides and offline checks

In MCP 0.2.0 and later, use the npm setup above and restart your client. No shop token is needed for writing guides or local checks. The server searches a local copy of public documentation and library Tasks. It cannot list a shop’s Tasks. [Ask Mechanic](https://learn.mechanic.dev/app/ask-mechanic) can show that list privately in the app. A connected [CLI](https://learn.mechanic.dev/resources/mechanic-cli) can list installed Tasks under its own API token permissions.

Before writing or editing a Task, call `get_task_writing_guide` with `{"section":"core"}`. Startup instructions stay short so the client can load the current guide on demand. Omit `section` for the full guide or request a reference by filename. Use `shop-events.md` for ShopifyQL events and custom webhook setup. MCP accepts Task content patches within the installed major and minor version (currently 1.1.x) with the same reference filenames. An incompatible download or a rollback keeps the last verified copy. An incompatible cache falls back to the package. The server verifies the bundled SHA-256 at startup. Each guide reports its version and SHA-256 for comparison with the CLI and Ask Mechanic.

The Form and Function guides and validators work offline without a shop or token. Use synthetic inputs because your MCP client and model see the arguments and reports.

1. Call `get_form_writing_guide` or `get_function_writing_guide` with `{}`. Choose an example using the optional `family` argument, such as `basic-form`, `warranty-request` or `discount` as appropriate. The response includes a guide, schema, example, available families, version and SHA-256.
2. Ask for a complete portable JSON definition. Pass the serialized definition as the `json` string to the matching validation tool. Keep the expected outcomes unchanged during repairs.
3. For `validate_form_definition`, optionally add up to 20 synthetic `cases`. Supply answers by field ID. Use `expected.errors` and `expected.visible` for field IDs, and `expected.fields` for the values the form would submit by field key. The report includes visibility, invalid IDs and submitted keys. It omits the submitted answer values. No files are uploaded or submissions sent.
4. For `validate_function_definition`, save test carts and their expectations in the portable definition. Review each cart result. An inputs-only cart, a pending result or an estimate still needs verification.
5. Inspect `valid` and each test result separately. A valid import can have no checked examples. Return the checked portable JSON for review in Mechanic. These two validators cannot save a draft to a shop, connect a webhook, approve changes or publish a rule.

Example cases for the `basic-form` template

```json
[
  {
    "name": "Missing email",
    "answers": {"name": "Example", "message": "Hello"},
    "expected": {"errors": ["email"]}
  },
  {
    "name": "Complete",
    "answers": {"name": "Example", "email": "demo@example.com", "message": "Hello"},
    "expected": {"errors": [], "visible": ["name", "email", "message"]}
  }
]
```

## Optional shop authoring on staging

All six authoring tools are off by default. To opt in, use Node 22+ on macOS or Linux and a trusted client that presents a human confirmation form. Choose a staging test shop allowlisted for Task authoring. Forms and Functions also require access to the corresponding feature. The separate in-app AI allowlist does not grant shop authoring access.

**Costs.** The single $10 lifetime staging Claude campaign covers the in-app assistant only. This server makes no model calls. Your MCP host may bill its own model usage separately, outside that cap.

Set these values for this MCP server only.

| Setting | Value |
| --- | --- |
| `MECHANIC_TASK_AUTHORING` | `staging` |
| `MECHANIC_SHOP_DOMAIN` | Exact lowercase domain, e.g. `example.myshopify.com` |
| `MECHANIC_API_TOKEN_FILE` | Absolute path to a regular file you own with mode `0600`, containing the staging API token |

Keep credentials out of prompts, repositories, command arguments and MCP configuration. The server verifies the token and shop before each authoring request, sends the shop header every time, and refuses redirects. Only `https://api-staging.mechanic.dev` is allowed for these calls. Remove `MECHANIC_TASK_AUTHORING` and any `MECHANIC_ACTIVATION` opt-in, then restart to disable all shop tools. The documentation and library tools work without these settings.

Use a test shop and synthetic examples. The MCP client and model can see Task code, Form and Function definitions, test inputs, options, previous settings, diagnostics and permissions. Keep customer data and secrets out of them. Use a client that shows the complete confirmation and requires a person to respond. A client that automatically accepts forms defeats this safeguard.

### Tasks

1. Call `preview_task` with `{ task }` for a new Task or `{ task, task_id }` to replace a disabled Task by UUID. Provide the entire Task including subscriptions, script, options and synthetic `preview_event_definitions`. Include `expected_actions` on every example. Use `{}` to assert no actions. Cover every subscription.
2. Compare the returned normalized Task with `before`. Review the script, settings, test results and detected permissions. Preview runs no actions. Preserve the examples during repairs and preview every edit.
3. Call `save_task_disabled` with the exact **returned** Task and the same optional ID. A person must confirm the full review in the client. Without a trusted form, repeat preview and review in Ask Mechanic. Neither tool can enable a Task.

### New Forms and Functions

1. Run `preview_form` with `{ json, cases }` or `preview_function` with `{ json }`. Use the same portable JSON string as the offline validator. A Form needs at least one checked synthetic case. A Function needs saved carts with expectations. Every case must match. An imported example still needs verification against shop products.
2. These tools create **new inactive drafts only**. Remove existing IDs, shop-specific bindings, webhook hints and resource selections. The server runs local checks, sends only the builder definition to staging and checks the returned definition again. Form answers stay local. Function carts are part of the saved definition. Inspect the normalized definition and every result.
3. Call `save_form_draft` or `save_function_draft` with exactly the same arguments used for preview. A person must confirm the review in the MCP client. Neither tool can update an existing resource, connect a webhook, submit a Form, activate a Function or publish a change.

### Review and limits

A single in-memory review token is shared across the six authoring tools in this stdio session. It expires after 15 minutes and is bound to the same credential, shop, resource type and reviewed content. It never goes to the model. Any new shop preview or save attempt consumes the prior review, including failed edits and declined saves. Preview again after a restart.

For HTTP 409, refresh the current settings and repeat preview and review. For HTTP 429, wait the indicated number of seconds. Writes are never automatically retried. Check the shop after an uncertain save before trying again.

HTTP 422 means the shop has reached its limit for that type. The default Task limit is 100 saved Tasks including disabled ones. Email team@usemechanic.com to request a higher Task limit. The staging API also limits each of Forms and unarchived Function drafts to 100 per shop.

## Separate live changes on staging

**These commands can affect a real shop.** Saving a disabled Task or an inactive draft never runs a live command. To expose these six additional commands, set `MECHANIC_ACTIVATION=staging` alongside `MECHANIC_TASK_AUTHORING=staging` and the shop and token-file settings above. Keep the extra opt-in unset unless you intend to make live changes. Remove it and restart MCP to withdraw live access.

On the staging API the shop must be eligible under both `TASK_AUTHORING_SHOP_IDS` and `ACTIVATION_SHOP_IDS`. Activating a Function also requires `FUNCTION_CLI_PUBLISH_SHOP_IDS`. The client's own model charges remain outside the in-app budget.

| Resource | Turn on | Turn off | Effect |
| --- | --- | --- | --- |
| Task | `enable_task` | `disable_task` | Matching events can run real actions. Disabling does not undo previous actions. |
| Form | `publish_form` | `unpublish_form` | A published Form can collect responses. Unpublishing removes access. |
| Function | `activate_function` | `deactivate_function` | Applying or removing a rule can change cart or checkout behavior. |

Each command takes only `{ "id": "<saved resource UUID>" }`. Request a specific live change separately. Turning on requires an inactive resource. Turning off requires a live one. The server verifies the staging shop, obtains a fresh five-minute review and shows a human the exact action, shop, ID, name, version, warnings and full settings. Turning something off reviews the currently live version. Confirm only if the client displays the entire review. Use a trusted client that supports native MCP form elicitation and requires a person to check the named approval box. An earlier save, chat message, tool argument or approval cannot authorize this change.

The server verifies the shop again before sending confirmation. The model receives only the target ID, resource type, action, status and live state. The MCP host renders the review and can see the settings. Review tokens stay out of model responses and confirmation forms.

A confirmed result reports the new state. A pending result has `active: null` because the outcome is still unknown. Check Mechanic before any further change. A declined, cancelled or unavailable confirmation sends no live update. Concurrent requests are rejected and the server never retries a change automatically. On 403, check prerequisites and permissions. On 409 or 503, check the current state in Mechanic before considering another review. On 429, respect the reported wait time.

## For maintainers
- Bundled data: `dist/data/index.json.gz`, `records.json.gz`, `manifest.json` (users don’t need source repos).
- Reproduce the release data offline after `npm ci` with `node scripts/restore-release-data.mjs`, then `npm run build`. The script checks the public records against the pinned manifest before rebuilding the search index. CI uses the same files.
- For a new snapshot, export the canonical public Markdown from a verified Learn build into a clean subdirectory of the matching mechanic-docs checkout. Use paths relative to the public root, with `README.md` for the home page. Set `MECHANIC_DOCS_PATH` to the export and `MECHANIC_TASKS_PATH` to the matching public task library checkout. Run `npm run build:data`. Verify both source revisions, page and task counts, and the changed records before copying `dist/data/records.json.gz` and `dist/data/manifest.json` to `scripts/release/`. Repeat the offline build and compare the results.
- Run `npm run test:updates` for public refresh tests and `npm run test:authoring-suite` for the offline guides, portable validators, schema dialect and all staging tools. The shop tests use real MCP stdio with synthetic credentials and a loopback API. Pull requests use a small synthetic index. With the full bundled index, also run `npm run test:smoke`, `npm run test:smoke-doc` and `npm run test:smoke-task`.
- Publish: bump version, `npm publish` (use `--access public` for scoped packages).

## Env (optional)
- `MECHANIC_SYNC_MINUTES` sets the interval from 1 to 1440 minutes (default 5). Use Node 22.2 or newer for the GitHub archive checksums.
- `MECHANIC_DATA_PATH` pins a local snapshot. Custom source paths or repo URLs also disable the public updater. With no bundled data, these development setups can still rebuild from local source repositories.

## Runtime
- Stdio transport with local TF-IDF search, fuzzy matching and pagination. Network refreshes are independent of searches and resource reads.

## Shop automation summaries (opt-in)

Available in MCP 0.2.0 and later. Each eligible shop starts with access off. The owner decides separately for each shop. Reinstalling requires a fresh opt-in. The current choice has no annual renewal. Only the owner can see recent changes in Mechanic. This read-only tool checks the shop owner's **Settings → General → Ask Mechanic** choice before each lookup. For this process only set `MECHANIC_AI_ACCESS=production`, `MECHANIC_SHOP_DOMAIN` to the exact myshopify.com domain, and `MECHANIC_API_TOKEN_FILE` to an absolute path to an owner-only token file. Keep it outside the project. Do not combine this with staging or endpoint overrides. Unset the opt-in and restart to remove access.

Use macOS or Linux, or a private Linux file in WSL. The token file must be a regular file owned by the current user with no group or other permissions. Only request exact saved names supplied by the user. Summaries describe structure, without code, values, customer submissions, events or runs. Anything shared with your AI client follows that client's data policy. Existing API tokens have broader rights independent of this setting. Never give the agent the token or file contents. Revoking a grant blocks subsequent lookups, but does not erase prior results.

The stdio server offers `get_automation_access` and `inspect_shop_automation` when explicitly configured. Neither tool can grant access, save or activate.

Ask your client to call `get_automation_access` with `{}`. With permission, try `inspect_shop_automation` with `{"kind":"form","name":"Repair request"}`, replacing the example with an exact saved name. You can also use `task` or `function`. The shop owner controls permission separately from any confirmation prompt in your client. See the [MCP setup guide](https://learn.mechanic.dev/resources/mcp).
