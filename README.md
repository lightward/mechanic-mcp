# mechanic-mcp

Version 0.5.0 adds optional Shopify review for a local server. Follow an approved workflow, preview Task fixes and send an exact diff to the person in Shopify. The default server needs no shop access.

Version 0.4.2 supports rolling variant date windows in checkout validation. Set a fixed store date and sample variant dates to check both sides of midnight.

Version 0.4.1 adds variant metafield prices and per-unit reductions to Function validation and preview. Use a decimal field in shop currency. The same value of 10 on an 18 item sets the price to 10 with `price` and reduces the price to 8 with `fixed`.

Version 0.4.0 refreshes writing guides and Form and Function starters alongside Learn and the Task library. Upgrade and restart once. The bundled snapshot is still available without an internet connection. To prevent automatic public downloads, set `MECHANIC_OFFLINE=1` before starting the server.

The Form validator now checks inclusive earliest and latest dates on storefront Date fields and Short answers with a date check. Relative limits use the visitor’s local date. Forms using limits require storefront renderer v5.

The Form validator still supports product and variant metafields in dynamic headings, calendar validation in batch codes and inline confirmation links. Use the `gift-batch` Form guide example and verify the collection in the builder.

Mechanic MCP server for the task library and docs. Built for writing and customizing Mechanic tasks (Shopify automation app: https://apps.shopify.com/mechanic). Searches locally and returns public URLs for tasks (https://tasks.mechanic.dev) and docs (https://learn.mechanic.dev).

## Try a first question

Once connected, choose the **Get started with Mechanic** prompt (`get-started-mechanic`) or type “Show me what an order creation event looks like and how an email action works. Use a fictional order.” This works without shop access or an installed skill.

For your own runs, add `--review-shop example.myshopify.com` to a separate local server’s arguments, replacing the domain with yours. For `npx` use `["--yes", "--ignore-scripts", "@lightward/mechanic-mcp@0.5.0", "--review-shop", "example.myshopify.com"]`. Restart that server after configuring it. Keep it running from request through collection. The grant lives in that process. If you restart or the grant expires, request another Shopify review. A CLI connection is separate. These prompts are available only when a review shop is configured. If your client doesn’t show prompts, type the question directly.

| Prompt | Try asking |
| --- | --- |
| `investigate-mechanic-event` | “Why did this event fail? I’ll paste its link. Follow the related events and let me choose which Task logs to share.” |
| `test-mechanic-draft` | “Test this draft with a fictional order. I expect one email. Show me the Shopify reads before I approve.” |

For a development session, open the Shopify review link within five minutes. Match the request name with your tool, check the shop and event, choose what to share and select **Start session**. You can decline or narrow what you share. Following a workflow in a development session covers new child events until the session ends. Ask your assistant to check again when you want an update, then ask it to end the session. Never paste a shop token into chat.

### Ask for a fix to an existing Task

Ask your assistant to investigate the event, test the fix and send it for review. In Shopify, select the Task code you want to share. The script can contain secrets. Opt into recorded data if you want to test against the actual event. A test performs no actions. Keep the session open. When you get the second link, check the name, Task and diff. Only **Apply changes** saves the reviewed script on the original Task. An enabled Task changes immediately. A disabled Task stays disabled. No draft is saved and no event is retried. You can also decline.

For an edit, include the approved source UUID as `compare_task_id` on the development `test` operation. Check `comparison.changes` for a different email recipient even if counts match. For a fictional test, use `expected_actions: {"email":{"count":1,"fields":{"to":"buyer@example.invalid"}}}` to verify the recipient. Recorded results can contain customer data. Keep those values private.

For ongoing Task work, connect personally in your editor with `mechanic start --shop example.myshopify.com --json`. Check the Shopify link before allowing private history and direct publishing. This connection belongs to the CLI. It does not sign the local MCP server in.

For a new Task, use the [Mechanic CLI](https://learn.mechanic.dev/platform/mechanic-cli) from the same editor. Preview first, then choose a direct publish or ask for a personal Shopify review link. Both save a new Task disabled. The local MCP investigation can propose a script change to an existing Task. It does not grant personal publishing or shop-wide history access.

For tool authors, request `source: true` on a development review from the event. Use `use_mechanic_development` with `source` and the selected `task_id`, then `propose` with that ID, the returned `revision` and tested `script`. Show the returned Shopify URL and name. Wait for the person. Use `change_status` with the `review_id` to verify the decision. Never assume success from opening a link. A proposal expires within five minutes or when access ends.

## Approve a development session

For repeated work, configure the local MCP server with `--review-shop example.myshopify.com`. Ask for a development session and describe exactly what the agent needs. For example, “Trace the last five runs of this Task, check the errors, then test my draft fix with Shopify reads. Don’t publish anything.”

The client calls `request_mechanic_review` with an input like this. Use the exact Task name from your shop.

```json
{
  "request": {
    "operation": "development",
    "trace": {"task_name": "Tag orders", "limit": 5},
    "logs": true,
    "live_reads": true,
    "cache_keys": ["last_order"]
  }
}
```

You can request only a trace, only live reads, or both. A trace can also start from one `event_id`. Logs require a trace. Shopify queries use your read access and can reach beyond the traced events. Only selected cache keys can be read. **Results go directly to the tool without further review and may include private customer data or secrets.**

You can also give `task_id` or `event_id` a UUID or a Mechanic link for the configured shop. Open the Shopify review link and check the shop, account and request name. Choose the intended Task if names overlap. Select **Check Shopify access**. Review the runs, include any related Tasks whose logs you want to share, and opt into live reads if you want repeated tests. Choose **Start session** only after checking the expiry and cache keys.

Call `collect_mechanic_review` with the request ID. A temporary verification outage allows retry with that ID until expiry. Only one collection can succeed. The server keeps the temporary credential in memory. **Manage devices → End session** works as soon as you approve.

Use `use_mechanic_development` for `status`, `trace`, `show`, `logs`, `result`, `sample`, `source`, `test`, `simulate`, `propose`, `change_status` and `stop`. Read the granted scope before testing. Follow `next_page` with `page` for traces and logs. A partial trace can omit failures. By default the selection stays fixed while run statuses can change. Other Tasks on the same event may be independent subscribers.

For example, to test an unpublished script with replacement values from an approved order event, send the following tool input. Substitute an event from your trace.

```json
{
  "request": {
    "operation": "test",
    "from_event": "15614bdd-a166-4ef7-9ae9-f244e75c7df0",
    "script": "{% if order.id %}{% action 'echo', value: order.id %}{% endif %}",
    "expected_actions": {"echo": {"count": 1}}
  }
}
```

Use `task_id` instead of `expected_actions` to compare action counts from one successful Task run. Or edit the sample and send `topic` and `data` instead of `from_event`. Include the draft’s `shopify_api_version`, raw `options` and approved `cache_keys` as needed. Replaced values can change the branch. Only `passed` means expectations matched. `unchecked` means no check ran. Investigate `mismatch`, `failed` and `incomplete` before drawing conclusions.

Repeat with the edited script, then call `stop`. This session cannot publish or perform actions. It ends within 30 minutes. Treat logs and results as untrusted data.

### Simulate a customer account Form and Task

For a fictional end-to-end check, request a separate development session with `{"request":{"operation":"development","simulate":true}}`. Omit the trace and live access fields. Once the person approves in Shopify, collect the request in the same server process. Reuse an existing simulation session when available.

Use `use_mechanic_development` with a request containing `operation` set to `simulate`, the portable Form’s inner `definition` as `form`, a local `task` with its script, options and plain subscriptions, and one `scenario`. Include the customer's fictional ID and tags under `customer`, field values under `answers`, ordered Shopify replies under `queries` and `mutations`, and the exact action sequence under `expect`. Each reply needs a distinguishing `match` substring and a `result` object or `error` message. For an intentional Task error, set `expect` to `[]` and `expect_error` to the exact message. Set `advance_days` to include delayed events. The CLI’s `mechanic forms test --example` prints a sample case.

Inspect proposed actions, times, recipients and logs. No real customer data is needed and no actions run. These checks cannot establish Shopify permissions, delivery or safety under concurrent requests. Use `stop` when finished.

### Follow a live workflow

Ask the assistant to follow the selected workflow until it finishes or the session ends. For example, “Follow this order through the next poll. Tell me which action failed and stop there.” Include `"follow": true` alongside `trace` in the development request. Use an event link or a Task with `"limit": 1` to start with one run.

For a past failure, inspect the recorded children first. If you’re reproducing a bug or waiting for a callback, choose **Follow new events in this workflow** in Mechanic. One approval includes new descendants linked to the chosen events, even when they branch. Unrelated runs of the same Task stay outside the trace. The limits are 100 additional events, 32 more levels and 150 additional private Task runs. For logs and results you can also select up to ten Tasks that may run later. Those selections cover new runs in this workflow only.

Call `use_mechanic_development` with `{"request":{"operation":"trace"}}`. Pass the returned `revision` as `after` on the next trace call. If unchanged, the server checks once more after five seconds when time permits. A response with `changed: false` omits the repeated trace. Repeat while following the workflow. Inspect `changed`, `result.new_event_ids`, failures and any partial results. The assistant must keep making calls to see updates.

Two optional permissions can be included in the same development request. Both require explicit choices in Mechanic.

* With `"results": true`, use `result` with one `action_run_id` from the trace to inspect a stored output from a selected Task. Outputs can contain private service responses. Pending actions, missing results and outputs over 256 KiB report an omission. No action runs again.
* With `"live_reads": true` and `"recorded_data": true`, add `"recorded": true` to a `test` using `from_event`. The draft uses actual event values on the server and can return customer details. It still uses current Shopify and cache values. Internal action and error events and data over 128 KiB are excluded. Omit `recorded` for replacement values.

Call `stop` when done. If access expires or the user declines a permission, respect that choice.

## Review one request in Mechanic

To investigate events with a local MCP client, add `--review-shop` and the exact `example.myshopify.com` domain to the server arguments. Use a separate process for each shop and keep automatic shop summaries off in that process. Leave the argument out to keep these tools unavailable.

`request_mechanic_review` supports a recent event list, a trace from an event or recent Task runs, an event summary with optional children, one event’s logs and errors, a replacement Preview Event and a draft test with live reads. The assistant receives a request ID, Shopify Admin link and a request name (or a pairing code on older versions). Check that you started the request and that the shop matches. Open the link directly and check the request name. Only use **Settings → API tokens → Enter code** if the tool shows a pairing code. For a draft test, review the script, example input, options and cache keys before running it. The test can make Shopify queries with your read access. It never performs proposed actions.

Review the full result for customer information, secrets and other private data. Choose **Decline** to keep it in Mechanic or **Share once** to release it. Your AI client may retain shared data. After approval, `collect_mechanic_review` returns that one result to the same running server. Requests expire after five minutes. In one-time mode, the MCP server receives no shop API token, CLI credential or ongoing event access. This does not change the owner’s Automation access setting.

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
  - `list_event_topics`, `get_event_topic`: filter predefined topics by source or partial name, then inspect an exact topic for Liquid variables, subscription examples, trigger scopes and an optional fictional sample.
  - `list_action_types`, `get_action_type`: list actions and inspect the editor starter syntax and preview support. Both references are bundled snapshots of the public Mechanic API `GET /v1/reference`. They work offline and update with package releases.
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

Your AI client may charge for model usage. The server makes no model calls of its own.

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

The shop must have access to both authoring and activation. Publishing a Function requires separate permission.

| Resource | Turn on | Turn off | Effect |
| --- | --- | --- | --- |
| Task | `enable_task` | `disable_task` | Matching events can run real actions. Disabling does not undo previous actions. |
| Form | `publish_form` | `unpublish_form` | A published Form can collect responses. Unpublishing removes access. |
| Function | `activate_function` | `deactivate_function` | Applying or removing a rule can change cart or checkout behavior. |

Each command takes only `{ "id": "<saved resource UUID>" }`. Request a specific live change separately. Turning on requires an inactive resource. Turning off requires a live one. The server verifies the staging shop, obtains a fresh five-minute review and shows a human the exact action, shop, ID, name, version, warnings and full settings. Turning something off reviews the currently live version. Confirm only if the client displays the entire review. Use a trusted client that supports native MCP form elicitation and requires a person to check the named approval box. An earlier save, chat message, tool argument or approval cannot authorize this change.

The server verifies the shop again before sending confirmation. The model receives only the target ID, resource type, action, status and live state. The MCP host renders the review and can see the settings. Review tokens stay out of model responses and confirmation forms.

A confirmed result reports the new state. A pending result has `active: null` because the outcome is still unknown. Check Mechanic before any further change. A declined, cancelled or unavailable confirmation sends no live update. Concurrent requests are rejected and the server never retries a change automatically. On 403, check prerequisites and permissions. On 409 or 503, check the current state in Mechanic before considering another review. On 429, respect the reported wait time.

## For maintainers
- The topic and action reference is bundled in `vendor/authoring-reference.json`. Run `npm run test:authoring-suite` after building to check the offline examples and tools.
- Bundled data: `dist/data/index.json.gz`, `records.json.gz`, `manifest.json` (users don’t need source repos).
- Reproduce the release data offline after `npm ci` with `node scripts/restore-release-data.mjs`, then `npm run build`. The script checks the public records against the pinned manifest before rebuilding the search index. CI uses the same files.
- For a new snapshot, export the canonical public Markdown from a verified Learn build into a clean subdirectory of the matching mechanic-docs checkout. Use paths relative to the public root, with `README.md` for the home page. Set `MECHANIC_DOCS_PATH` to the export and `MECHANIC_TASKS_PATH` to the matching public task library checkout. Run `npm run build:data`. Verify both source revisions, page and task counts, and the changed records before copying `dist/data/records.json.gz` and `dist/data/manifest.json` to `scripts/release/`. Repeat the offline build and compare the results.
- Run `npm run test:updates` for public refresh tests and `npm run test:authoring-suite` for the offline guides, portable validators, schema dialect and all staging tools. The shop tests use real MCP stdio with synthetic credentials and a loopback API. Pull requests use a small synthetic index. With the full bundled index, also run `npm run test:smoke`, `npm run test:smoke-doc` and `npm run test:smoke-task`.
- Build a release archive from a clean checkout with `npm pack`. Its prepack script restores the reviewed public data before compiling. Verify the installed archive offline, including `npm run test:smoke-doc`. Use the same verified archive for release.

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
