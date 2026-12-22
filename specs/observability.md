# Observability

Approved by the requester, December 2026. Delivered as five steps, each its own Linear issue (see Delivery).

## Summary
Feanor records what it does in one activity log, so people, operators and Feanor itself can see what happened to a task and what is going wrong. Today that picture is spread over five places, and the live QA (December 2026) had to piece it together from all of them to find each bug:

| Where | What it holds | What's missing |
| --- | --- | --- |
| D1 `steps` | One row per finished stage: model, cost, result | A run that is stopped or dies writes nothing |
| D1 `events` | Webhook delivery IDs, kept only to skip duplicates | Source, type, outcome, timing, errors |
| Worker logs | About 30 free-text `console.log` lines | Short retention, only in the Cloudflare dashboard, no filter by task |
| GitHub Actions logs | Each run's own output | One run at a time, not tied to the Linear session or the console |
| Tracking issue state | The resume point | No history |

This spec adds:
1. An `activity` table in the relay's D1, written by the relay and the runner.
2. A watchdog that flags work that started and never finished.
3. A read API in the shape that [openstatus data-table-filters](https://github.com/openstatusHQ/data-table-filters) expects.
4. An Activity view in the console built from those blocks: faceted filters, a timeline chart, an infinite table, a row sheet, and a choice between **Live** and **Refresh every…**. It follows the log viewers in the Cloudflare and Vercel dashboards.

It follows the rule in `AGENTS.md`: activity changes on its own schedule, so it lives in D1. A self-hoster's relay has its own D1 and so keeps its own activity.

## Behavior
1. **What is recorded.** One row for each thing Feanor does or refuses to do:
   - a webhook received, ignored or rejected;
   - a dispatch sent or failed;
   - a run started or finished;
   - a stage started or finished;
   - a gate or budget block;
   - a console action;
   - a watchdog flag;
   - an error.

   Each row has a time, level, source, kind, outcome and short message. It also carries the IDs that tie it to a task: repository, issue, Actions run, stage and webhook delivery, and the task's integration with its own IDs (for Linear, the workspace, the issue identifier and the agent session). Some rows also have a duration or cost.
2. **What is never recorded.** Request bodies, prompts, replies, issue text, tokens or secrets. A message is written by Feanor from a template (for example, "Dispatched `linear-prompt` to Jopgood/feanor-sandbox #15"). It never quotes outside input. The console already shows titles and threads from where they live.
3. **Stopped and crashed runs.** Every run that starts reports how it ended (finished, failed, stopped or cancelled), even when the job is cancelled or times out. A run that ends without reporting is caught by the watchdog (behavior 4).
4. **Watchdog.** Every 5 minutes the relay checks for work that started and never finished. It flags it with an `error` row:
   - **Run never started:** a dispatch with no `run.started` within 10 minutes. Causes include Actions turned off, a missing workflow or a missing secret.
   - **Run never ended:** a `run.started` with no `run.finished` 10 minutes after the stage timeout (120 minutes). The watchdog reads the run's conclusion from the Actions API and records it.
   - **Request left unanswered:** a request from an integration (for Linear, an agent session prompt) with no dispatch and no reply within 2 minutes. This is the JOP-104 "Thinking…" hang.

   A flag is raised once per task and cause. It is cleared by the next row that shows progress on that task.

   The watchdog also **tells the task's integration**, so the person who asked isn't left waiting. Linear posts an error activity on the agent session, which ends "Thinking…" with a message saying what went wrong and that a retry is available from the console. A GitHub task gets a comment on its tracking issue. A console task needs nothing more, as the console shows the flag. The watchdog itself knows nothing about Linear or GitHub (see Integrations below).
5. **Retention.** Rows older than 30 days are pruned by the watchdog's cron. A self-hoster sets their own number of days, or `0` to keep every row.
6. **Storing activity elsewhere.** A self-hoster can also send activity to a store of their own choosing. Each row is also written to Workers Logs as one JSON line (see Writing), and Cloudflare's OpenTelemetry export sends Workers Logs to any OTLP destination: Grafana, Honeycomb, Axiom, Sentry, PostHog, New Relic, or their own receiver. This is set up in the Cloudflare dashboard and needs no Feanor code. The README's Self-hosting section explains how. D1 stays the source the console reads, so it works whatever else they choose.
7. **Who sees what.** A signed-in user sees activity for the repositories they can see in the console, as with tasks. Rows with no repository are shown only to people with access to a repository linked to that integration account, for example a webhook from a Linear team that isn't linked yet.
8. **Activity view.** It is the console's `activity` view, both for one repository and for all of them. It has the following parts:
   - **Filters**, in a sidebar on the left. Each is a facet with counts: Level, Source, Kind, Outcome, Repository (in all-repositories scope), Stage and Duration (a slider). A time range picker offers the last 15 minutes, hour, 24 hours or 7 days, or a custom range. Facet counts follow the other filters.
   - **Search**, a command-style input at the top that takes `key:value` filters (for example `level:error repo:feanor-sandbox issue:15`). It keeps a history and supports keyboard shortcuts, as in openstatus.
   - **Live or Refresh**, in a single control at the top right:
     - **Live** polls for new rows every 5 seconds and adds them at the top. A marker row shows where live mode started, and older rows are dimmed.
     - **Refresh every** 10 seconds, 30 seconds, 1 minute or 5 minutes, or Off, reloads the view from the top on that interval.
     - A refresh button reloads it now.

     Live and Refresh every can't both be on. Both pause while the tab is hidden, and the choice is kept for the next visit.
   - **Timeline chart**, above the table. It shows rows per time bucket, stacked by level. Dragging across it narrows the time range.
   - **Table**, with these columns: Time, Level, Source, Task (`repo#issue`, with the integration's ID when there is one, such as JOP-121), Kind, Message and Duration. It is sorted newest first, loads more rows as you scroll, and renders only the rows on screen.
   - **Row sheet.** Clicking a row opens a side sheet with every field. It links to the Actions run, the tracking issue, the pull request and the task in its integration (the Linear issue, for example). "Open task", at its top, opens the task's timeline in the console (behavior 9), when the row has a task. "Filter to this task" filters the view to that task. A task's own timeline has neither.
   - **Empty state.** When nothing matches, the view says so, with one-click ways to widen the time range or clear the filters (like Vercel's "No Runtime Logs in the Last 30 Minutes").
   - **Address.** The filters are kept in the address, so a filtered view can be shared or bookmarked, for example `#/all/activity?level=error&range=24h`.
9. **Task timeline.** The task detail page gets an Activity tab with the same rows for that task, oldest first: webhook, dispatch, run, stages, gates and errors. Watchdog flags are highlighted. It is live while the task is running.
10. **Health badge.** The sidebar's Activity entry shows the number of watchdog flags still open in the scope being viewed. Clicking it opens the view filtered to those flags.
11. **Feanor reads its own activity.** When a stage is retried, the runner reads the task's recent `warn` and `error` rows and adds them to the stage's context, so the agent knows why the last attempt ended. Later, an MCP endpoint will let any Claude session query activity with the same filters (see Later).

## Technical design

### The `activity` table (`.factory/relay/migrations/0006_activity.sql`)
```sql
CREATE TABLE activity (
	id TEXT PRIMARY KEY,          -- time-sortable (ULID), so ties on `at` still page in order
	at INTEGER NOT NULL,          -- epoch ms; the cursor
	level TEXT NOT NULL,          -- debug | info | warn | error
	source TEXT NOT NULL,         -- what wrote the row: an integration (linear, github), console, runner, relay or watchdog
	kind TEXT NOT NULL,           -- e.g. webhook.received, dispatch.sent, run.finished, gate.blocked
	outcome TEXT NOT NULL,        -- ok | skipped | blocked | failed | stopped
	integration TEXT,             -- where the task came from: linear | github | console | ...
	account TEXT,                 -- the integration's account (a Linear workspace), for rows with no repository yet
	external_ref TEXT,            -- the task's ID there, e.g. JOP-121
	external_session TEXT,        -- the integration's conversation, e.g. a Linear agent session
	repo TEXT,                    -- lowercased owner/name
	issue INTEGER,                -- tracking issue
	run_id TEXT,                  -- Actions run ID
	stage TEXT,
	delivery_id TEXT,             -- webhook delivery, joins `events`
	duration_ms INTEGER,
	cost_usd REAL,
	message TEXT NOT NULL,        -- from a template, at most 300 characters
	data TEXT                     -- small JSON per kind (status codes, counts), at most 2 KB
);
CREATE INDEX activity_at ON activity (at);
CREATE INDEX activity_task ON activity (repo, issue, at);
CREATE INDEX activity_run ON activity (run_id);
CREATE INDEX activity_open ON activity (kind, at); -- the watchdog's lookups
```
- **Kinds** are a closed list in `src/types/activity.ts` (a union of string literals), each with the zod schema for its `data`. `kind` is what the console facets and the watchdog match on, so a new kind is a code change, reviewed in a pull request.
- **`steps` stays** as the record of cost and results that the Steps table and budgets read. `stage.finished` rows carry the same cost, so the activity log alone tells the story. **`events` stays** for deduplication. `webhook.received` rows carry its `delivery_id`.
- **No integration columns.** The table names no integration: a new one (Slack, Jira) fills the same four columns, and the console's filters and links come from the integration's own description (see Integrations).
- **Volume.** A task writes about 20 rows. At 100 tasks a day and 30 days, that is about 60,000 rows, far below D1's limits.

### Writing
- **Relay: `src/log.ts`.** `log(env, ctx, entry)` validates the entry against its kind's schema and inserts the row with `ctx.waitUntil`, so the response never waits on it. It also writes the same fields as one JSON line with `console.log`, so the Cloudflare dashboard can filter by `repo` or `kind`. A failed insert is printed and never fails the request. The 32 free-text `console.log` calls become `log` calls. The only exceptions are local debugging lines, which use `level: "debug"` and are dropped unless the `LOG_DEBUG` var is set (off by default). These JSON lines are also what a self-hoster's OpenTelemetry export sends on (behavior 6).
- **Runner: `POST /runner/activity`.** This route is authenticated by Actions OIDC like the other `/runner/*` routes, and the repository comes from the token. `run-stage.ts` posts:
  - `run.started` as soon as it has the task;
  - `stage.started` and `stage.finished` around each stage;
  - `gate.blocked` and `budget.blocked` when those stop a stage.

  A new last step in `.github/workflows/factory.yml`, `Report run end` (`if: always()`), posts `run.finished` with `job.status`. That covers success, failure, cancellation (Stop) and timeout. If the relay can't be reached, the run still ends normally.
- **Runner: `GET /runner/activity?issue=`.** This gives a task's recent rows, for behavior 11. It uses the same OIDC check and the repository from the token. The runner keeps the `warn` and `error` rows and the stops, which are `info`. A reply that restarts a failed, stopped or dead task counts as a retry.

### Integrations
Observability is the first part of Feanor built so that Linear is one integration among several rather than part of its core. Today Linear code runs through the relay and the runner. For example, `linear-agent.ts`, `config.ts`, `console-auth.ts`, `projects.ts` and `runner.ts` in the relay, and `run-stage.ts` and `linear-issue.ts` in the runner, mention it 20 to 56 times each. This spec doesn't move that code. It adds the seam that the move will use, and uses it only for observability:
- **`src/types/integration.ts`** defines the `Integration` interface (internal types live in `types/`, per `AGENTS.md`):
  - `name`, for example `"linear"`;
  - `describe(row)`, which gives the label and link for a row's `external_ref` (for example "JOP-121" and its Linear URL), so the console never builds a Linear URL itself;
  - `notify(env, task, flag)`, which tells the person who asked that something went wrong (behavior 4).
- **`src/integrations/linear.ts`** and **`src/integrations/github.ts`** implement it, the Linear one by calling the existing agent-activity code in `linear-agent.ts`. **`src/integrations/index.ts`** is the registry, keyed by name.
- **Core code calls only the registry.** `log.ts`, the watchdog and `/api/activity` import `integrations/index.ts`, never a Linear or GitHub module. A test checks that by reading their imports.
- **Settings.** An integration that isn't set up (no `LINEAR_CLIENT_ID`, for example) isn't in the registry, so a self-hoster without Linear gets no Linear rows, filters or notifications.

Moving the rest of the Linear code behind this interface (webhooks, sign-in, linking teams, the runner's Linear issue handling) is its own spec, `specs/integrations.md`, to be written next.

### Watchdog
- `wrangler.jsonc` gets `"triggers": { "crons": ["*/5 * * * *"] }`, and `src/index.ts` exports a `scheduled` handler that calls `src/watchdog.ts`.
- Each rule is one SQL query over `activity` (indexed by `kind, at`), and each match writes a `watchdog.flagged` row with `data.cause`. A flag is open until a later row on the same task has `outcome: ok`.
- "Run never ended" reads the run from the Actions API with the installation token for that repository, and records its conclusion in the flag.
- A new flag calls `notify` on the task's integration from the registry, once per flag. A failed notification is logged as its own `warn` row and isn't retried.
- The same handler deletes rows older than `ACTIVITY_RETENTION_DAYS` (a var, default `30`; `0` keeps every row).
- The tests use the existing D1 and GitHub fakes in `src/testing.ts`, with the clock passed in.

### Reading: `GET /api/activity`
This route implements the data-table-filters list contract (`docs/data-layer`), as plain JSON with ISO timestamps. The console reads it with `autoParser(schema)`.
- **Query parameters.** A zod schema parses them, and unknown parameters are ignored, as the contract requires.
  - `scope=all` or `repo=`, as in `/api/tasks`. `scope=task`, with `repo` and `issue`, counts `totalRowCount` over that task only.
  - Checkbox filters: `level`, `source`, `kind`, `outcome`, `repo` and `stage` (comma lists), and `flag` (`open` or `cleared`), a watchdog flag's state, which the relay works out for each listed row.
  - Input filters: `issue`, `external_ref` and `run`.
  - `duration`, a slider written as `min-max`.
  - `at`, a time range written as `from-to` in epoch ms.
  - `cursor`, `direction` (`next` or `prev`), `size` (default 50, at most 200), `sort` (`at.desc`, or `at.asc` for a task's timeline), and `_meta=false`.
- **Response.**
  - `data`.
  - `meta.totalRowCount` and `meta.filterRowCount`.
  - `meta.facets`, built with three-pass filtering, so the duration slider's bounds don't collapse while you drag it.
  - `meta.chartData`, counts per bucket by level. Buckets are `(at / size) * size` in SQL, with a size that follows the range: 1 minute up to 1 hour, 15 minutes up to 24 hours, then 1 hour.
  - `nextCursor` and `prevCursor`.
- **Access.** The route restricts every query to the repositories the session can see (behavior 7), before any filter is applied. It uses the same repository list as `/api/tasks?scope=all`.
- **The SQL** is built in `src/activity-query.ts` from the parsed filters, with bound parameters only. It is unit tested on its own, and against SQLite through the fixtures (below).

### Console
- **Dependencies:**
  - `@tanstack/react-query`, `@tanstack/react-table` and `@tanstack/react-virtual`.
  - From the data-table-filters registry (`components.json` `registries`): `data-table`, `data-table-schema`, `data-table-query`, `data-table-live`, `data-table-chart`, `data-table-sheet`, `data-table-cell` and `data-table-filter-command`.

  They install as source with `npx shadcn@latest add @data-table-filters/<block>`, on Radix. The blocks don't import Next.js, so they work under Vite. Keep `cn` from the `cn` package when the CLI adds files (`AGENTS.md`).
- **Schema.** `src/lib/activity-schema.ts` defines the table with `createTableSchema`:
  - `level` uses `col.presets.logLevel`;
  - `at` uses `col.presets.timestamp`, in the browser's time zone, with UTC in the sheet;
  - `duration_ms` uses `col.presets.duration("ms")`;
  - `source`, `integration`, `kind`, `outcome`, `repo` and `stage` are checkbox filters;
  - `message` is text;
  - the IDs appear in the sheet only.

  The columns, filter fields and sheet fields are all generated from it.
- **Filter state in the address.** The console routes by hash, so a custom `StoreAdapter` (`src/lib/activity-store.ts`) keeps the filter state in the hash's query, after `?`. `route.ts` learns `activity` as a view and keeps that query part. The adapter is made of pure functions with tests, as `route.ts` is.
- **Fetching.** `createDataTableQueryOptions` with `timestampCursorPagination()`, `skipMetaOnPagination: true` and the console's `get` (cookie auth) as its `fetch`. A single `QueryClientProvider` wraps the app.
  - **Live** uses the `data-table-live` button and `fetchPreviousPage`.
  - **Refresh every** uses `refreshDataTableQuery` on an interval. It is a small `RefreshMenu` (shadcn `dropdown-menu`) next to the `DataTableRefreshButton`.
  - The choice is saved in `localStorage`.
- **Task timeline** uses the same query options, with `repo`, `issue` and `sort=at.asc` set. **The health badge** counts the rows of `flag=open`, and links to that filter. `kind=watchdog.flagged` would also count flags that were cleared.
- **Later in the same project:** move `usePoll` and `useLoad` onto TanStack Query (`refetchInterval`, pause while hidden), so the console has one way of fetching. This is its own pull request, as it touches every view.
- **Fixtures.** The fixtures server seeds a few hundred rows across both fixture repositories: every kind, some errors, and an open watchdog flag. It serves `/api/activity` by running the relay's `activity-query.ts` SQL against `node:sqlite` (built into Node 22) with the migrations applied. `pnpm fixtures` then shows a realistic view, and the SQL is tested on a real SQLite.

## Decisions
- **D1 vs Workers Logs or Analytics Engine.** D1. Workers Logs keeps a few days and is only in the Cloudflare dashboard. Analytics Engine is sampled and can't return single rows. D1 is already where task data lives, a self-hoster owns it, and SQLite handles this volume. Workers Logs still gets the same fields as JSON, for operators who prefer the dashboard.
- **One activity table vs adding columns to `events` and `steps`.** One table. Both of those have one job each (deduplication, cost), and a task's story crosses both plus runs, gates and the watchdog.
- **data-table-filters vs a hand-built table.** data-table-filters. It is what the Cloudflare and Vercel log viewers look like, it is built on shadcn and TanStack, it installs as source we own, and its list contract is documented and has a conformance check. Our endpoint can run that check in CI.
- **Templated messages vs raw text.** Templated, so the log can be shown to anyone who can see the repository without leaking the content of prompts or replies.
- **Linear as an integration.** The watchdog tells the person who asked (behavior 4), but through the `Integration` interface, so observability doesn't depend on Linear and the rest of the Linear code can move behind the same interface later.
- **Other stores through OpenTelemetry vs Feanor's own exporters.** OpenTelemetry. Cloudflare already exports Workers Logs to any OTLP destination, so the JSON lines reach whatever store a self-hoster chooses without Feanor maintaining an exporter per vendor.
- **Filter state in the hash vs nuqs.** The hash. The console routes by hash, and splitting state between `?` and `#` would make links fragile. The adapter is small.
- **Retention (requester).** 30 days by default. A self-hoster can change it, keep every row (`0`), or send activity to their own store through OpenTelemetry.
- **The watchdog tells Linear (requester).** Yes, from step 2, through the `Integration` interface, so Linear is an integration rather than part of the core.
- **Debug rows (requester).** Off by default.

## Assumptions
Choices made without an answer from the requester. Change them in review if they're wrong.
- The watchdog runs every 5 minutes. Its thresholds: 10 minutes for a run to start, the stage timeout plus 10 minutes for it to end, and 2 minutes for an integration request to be answered.
- Live polls every 5 seconds (the `data-table-live` default). Refresh every offers 10 seconds, 30 seconds, 1 minute and 5 minutes.
- Pages hold 50 rows by default and 200 at most. The table sorts by time only.
- Messages are at most 300 characters, and `data` at most 2 KB.
- The fixtures server runs the relay's SQL on `node:sqlite`, which Node 22 includes.

## Out of scope
- Moving the rest of the Linear code behind the `Integration` interface (webhooks, sign-in, linking teams, the runner's Linear issue handling). That is `specs/integrations.md`, written next.
- **MCP.** The `data-table-mcp` block, at `/api/activity/mcp` and behind the console sign-in, so Claude sessions (and Feanor's own) can query activity with the same filters.
- **Alerts** to Slack or email for operators, through the same `Integration` interface.
- **An R2 archive** of pruned rows, for self-hosters who want long-term storage on Cloudflare without OpenTelemetry.
- **Natural-language filters** (`data-table-filter-command-ai`).
- **Saved views**, like Cloudflare's Saved Queries.

## Validation
Every step passes the checks in `AGENTS.md`. Then, for each step:
1. **Log foundation.**
   - Relay tests: `log()` rejects an unknown kind or bad `data`, drops `debug` rows unless `LOG_DEBUG` is set, and never fails the request when the insert fails.
   - Relay tests: webhooks, dispatches and console actions each write their row, with the IDs filled in and no body text.
   - Relay tests for `/api/activity`: each filter, three-pass facets (the duration slider's bounds don't move with its own value), chart buckets for each range size, cursors both ways, `_meta=false`, and access (rows of a repository the user can't see are never returned, whatever the filters).
   - The data-table-filters conformance check passes against the fixtures server's `/api/activity`.
   - Live: after deploy, a sandbox task's rows appear in `/api/activity?repo=jopgood/feanor-sandbox`.
2. **Runner, watchdog and integrations.**
   - Runner tests: the runner posts `run.started`, `stage.*`, `gate.blocked` and `budget.blocked`, and a relay failure doesn't fail the run.
   - Relay tests, with the clock passed in: each watchdog rule flags once, a later `ok` row clears the flag, a new flag calls `notify` once through the registry, and pruning keeps every row when retention is `0`.
   - A test reads the imports of `log.ts`, `watchdog.ts` and the `/api/activity` code and fails on any Linear or GitHub module.
   - Live: a sandbox task stopped from the console ends with a `run.finished` row with outcome `stopped`. A Linear request the relay is made to drop ends "Thinking…" with the watchdog's error within 7 minutes.
3. **Activity view.**
   - Console tests: the hash store's pure functions (parse, format, and a round trip of every filter type), and `route.ts` with the `activity` view.
   - With `pnpm fixtures`: screenshots of the filters with counts, the chart (including drag to zoom), Live with its marker row, Refresh every, the row sheet with its links, and the empty state.
   - Live: the view on the sandbox and on all repositories.
4. **Task timeline and health badge.**
   - Screenshots with fixtures: a task's timeline, and the badge with an open flag that links to the filtered view.
   - Every view works on TanStack Query, the existing console tests pass, and polling still pauses while the tab is hidden.
5. **Feanor reads its activity.**
   - Runner test: a retry's context includes the task's recent `warn` and `error` rows, and a first run's context doesn't.
   - Live: a sandbox retry after a stop names the stop in its context (visible in the step's trace).

## Delivery
Each step is its own pull request, deployed and checked live in the sandbox before the next starts.
1. **Log foundation.** The migration, `log.ts` and its kinds, and the relay's rows for webhooks, dispatches and console actions. `GET /api/activity` with filters, facets, chart data and cursors, and the fixtures server's `/api/activity` on `node:sqlite` with seeded rows.
2. **Runner, watchdog and integrations.** `POST /runner/activity` and `GET /runner/activity`, the runner's rows, the `Report run end` workflow step, the `Integration` interface with Linear and GitHub, and the cron watchdog with notifications and pruning. The README covers the retention setting and OpenTelemetry export.
3. **Activity view.** The data-table-filters blocks, TanStack Query, the hash store, Live and Refresh every, the chart, the row sheet and the empty state.
4. **Task timeline and health badge,** then `usePoll` and `useLoad` moved onto TanStack Query.
5. **Feanor reads its activity:** recent warnings and errors in a retry's context.
