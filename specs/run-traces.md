# Run traces

Part of JOP-143. The requester accepted the interview's recommendations (December 2026), with one change: keeping images is a setting, off by default. One accepted answer is revised below because of a later test (Decisions, "Tokens and cost per turn").

## Summary
Feanor keeps a trace of what happened inside every stage run: its turns, tool calls and subagents, with time, tokens, cost and errors. Summaries (spans) go in the relay's D1. The full redacted transcript goes in R2. The console shows each trace as a waterfall. Today this exists only as an unredacted file in a GitHub Actions artifact that expires after 30 days, and on a public repository anyone signed in to GitHub can download it.

## Behavior

### Capture
1. Every stage run that starts `claude` gets one trace, including failed runs. A budget stop runs nothing and has no trace.
2. A trace is a tree of spans: **stage** → **turn** → **tool call** or **subagent** → the subagent's own turns, at any depth. Traces from the same Actions run share a run ID, which is the "run" level.
3. Each span has a type, name, start, duration, error flag, and a preview of its input and output (200 characters each). A turn also has its model, tokens (input, cache read, cache write, output) and cost. A subagent shows the totals of the turns inside it, and the stage shows the run's totals.
4. Subagent text and thinking are always captured.
5. If a turn's output tokens or cost can't be read, they show as "—", never as a guess. The stage's own totals still show.
6. Requests that belong to no turn, such as compaction, are summed as "Other requests", so the parts add up to the stage's total.
7. A stage cut off by Stop, a timeout or a crash keeps a trace of what it did up to then, marked **interrupted**. If GitHub removes the machine before the job's last steps run, the trace is lost.

### Redaction
8. Everything is redacted in the runner before it is uploaded or written to an artifact. This covers the transcript, the previews and the prompt. Previews are cut after redaction, so a cut can't hide part of a secret from the check.
9. These are replaced with `[redacted:<name>]`:
   - the value of every secret the job holds (see Technical design), including every GitHub App token the run was given, not only the current one;
   - the same values when JSON-escaped, URL-encoded or base64-encoded, and a value cut short by truncated output;
   - common formats: GitHub, Anthropic, OpenAI, AWS, Google, Slack, Linear, Stripe and npm tokens, `whsec_` secrets, JWTs, private key blocks, passwords in URLs, and `Authorization` headers.
10. The finished output is then searched again for every known value. If one is found, or redaction throws, nothing is uploaded or put in an artifact, and the run log has a warning that names the stage but not the value.
11. A transcript line that isn't valid JSON is replaced with a note of its size.

### Images
12. By default each image, or other base64 file, is replaced with a note of its type and size. Setting `traces: { images: true }` in the repository's `factory.yaml` keeps them. The README warns that redaction can't see a secret shown in a picture.

### Storage and upload
13. The trace is uploaded after the stage's message is posted, so it never delays a reply. It opens in the console within a minute of the stage ending.
14. An upload that fails never fails or stops the run.
15. Once the app has stored the transcript, it isn't put in the Actions artifact. A redacted copy goes there only when there is no relay, the upload failed, or the relay has no bucket.
16. A relay with no R2 bucket still stores spans and previews. The console then says that full content isn't stored.

### Retention
17. `TRACE_RETENTION_DAYS` sets how long traces live: 30 days by default, and `0` keeps them forever. It is separate from `ACTIVITY_RETENTION_DAYS`.
18. The relay's cron deletes older traces from R2 first, then D1. If either fails, the next pass, 5 minutes later, tries again. No R2 object is left without a row that points to it.
19. Step rows stay after their trace is deleted.

### Access
20. A user sees traces only for repositories they can see in the console. Any other trace is a 404, whether or not it exists, and is refused before R2 is read.
21. A run can write traces only for its own repository. A stored trace can't be overwritten.

### Console
22. A trace has its own page, `/r/<owner>/<name>/traces/<id>`. Selecting a span adds `?span=<n>`, so a link opens that span.
23. The page has:
    - a header: task, stage, result, model, duration, tokens, cost, the Actions run, and links to the run's other stages;
    - the waterfall: one row per span, indented by depth, with its name, a bar on the stage's time axis, tokens and cost. Errors are marked. Rows collapse, and subagents start collapsed;
    - a search over names and previews, and an "Errors only" filter;
    - a detail panel for the selected span with its full input and output, loaded from R2 when a span is first opened. Text over 100 KB is cut, with "Show all".
24. Links to the trace:
    - each row of the task page's Steps table;
    - `stage.finished` rows in the Activity view and the task's timeline, in the row sheet;
    - interrupted runs, which have no step row, as extra rows in the Steps table with the result "Interrupted".
25. A step without an openable trace says why: **Trace expired** when it is older than the retention period, otherwise **No trace** (older steps, or a failed upload).

### OpenTelemetry export
26. Off by default. With a destination set, the relay sends each stored trace's spans to it over OTLP, using the GenAI semantic conventions.
27. Only structure, names, timing, tokens, cost and errors are sent. A second setting adds the redacted previews. Full transcripts are never sent.
28. A failed export is logged as a `warn` activity row and isn't retried. It doesn't affect the stored trace.

## Technical design

### Runner: capture (`run-stage.ts`, new `trace-capture.ts`)
- `runClaude` becomes async: `spawn` with stdout going straight to a file, `$RUNNER_TEMP/feanor-traces/<trace id>.jsonl`. The runner reads that file when the stage ends. A cut-off stage therefore leaves its output on disk.
- Next to it, `<trace id>.json` holds the trace's header (issue, stage, model, start), written before the stage starts and removed after the upload.
- `claudeArgs` adds `--forward-subagent-text`, and `FactoryFile` gets the optional `traces.images`.
- **Tokens and cost** come from Claude Code's own telemetry. The runner listens on `127.0.0.1` on a free port and sets these for `claude`:
  - `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_LOGS_EXPORTER=otlp`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/json` and `OTEL_EXPORTER_OTLP_ENDPOINT`;
  - none of the content options, so no prompts or tool content are sent.

  It keeps only `api_request` events, and joins each to the transcript's `assistant` lines by `request_id`.
- `claude`'s environment no longer includes `FACTORY_ARTIFACTS` or the trace folder. Today a worker that runs the runner's own tests writes false lines into the real transcript.
- The first transcript line is Feanor's own: `{"type":"feanor.stage", …}` with the prompt, worker, model and effort, so a run can be replayed.

### Runner: redaction (`redact.ts`)
- **Which variables are secret:** `GH_TOKEN`, `GITHUB_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ACTIONS_ID_TOKEN_REQUEST_TOKEN` and `ACTIONS_RUNTIME_TOKEN`, plus any whose name contains `TOKEN`, `SECRET`, `KEY`, `PASSWORD`, `CREDENTIAL` or `PRIVATE`. Values shorter than 8 characters are skipped. A value with several lines is also matched line by line.
- `ensureAppToken` adds each token it is given to a list, kept in a `0600` file in the trace folder so the final workflow step has it too.
- It walks each parsed line and redacts every string and object key, then writes the JSON again. Base64 is matched at all three byte offsets, which covers git's `x-access-token:<token>` header.

### Runner: spans (`spans.ts`, `schemas/transcript.ts`, `types/span.ts`)
- Pure function: redacted lines and `api_request` events in, spans out.
- A turn is all `assistant` lines with the same `message.id`. It runs from the start of its request to its last tool result, so its tool calls sit inside it.
- A tool call runs from its `tool_use` to its `tool_result`. An `Agent` call is a `subagent` span. A background one ends at its `task_notification`.
- Children find their parent through `parent_tool_use_id`. An unknown parent becomes the stage.
- Stage cost is the last result line's `total_cost_usd`, which is cumulative. Its `usage` isn't, so stage tokens come from the telemetry, or `modelUsage` without it.
- A trace keeps its first 5,000 spans, and records how many were left out. The transcript is still whole.

### Runner: upload (`trace-upload.ts`)
- Called after each stage, and by a new workflow step, `Upload unfinished traces` (`if: always()`, before `Upload run artifacts`, 3-minute limit), for any trace whose header file is still there. It retries failed uploads and marks cut-off stages as interrupted.
- Two requests, each with a 60-second timeout and one retry:
  1. `POST /runner/spans` with the header and spans.
  2. `PUT /runner/transcript?trace=<id>` with the gzipped transcript.
- A transcript over 50 MB compressed first loses its images, then has tool results cut to 100 KB each.
- `StepRecord` gets an optional `trace_id`. `POST /runner/trace` keeps its name and still takes one step record.

### Relay: storage
Migration `0007_traces.sql`:

```sql
CREATE TABLE traces (
	id TEXT PRIMARY KEY,            -- UUID made by the runner
	repo TEXT NOT NULL,             -- lowercased, from the OIDC token
	issue INTEGER NOT NULL,
	run_id TEXT NOT NULL,           -- Actions run, from the OIDC token
	stage TEXT NOT NULL,
	model TEXT NOT NULL,
	status TEXT NOT NULL,           -- ok | failed | interrupted
	started_at INTEGER NOT NULL,    -- epoch ms
	duration_ms INTEGER NOT NULL,
	input_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, output_tokens INTEGER,
	cost_usd REAL,
	other_cost_usd REAL,            -- requests that belong to no turn
	spans_dropped INTEGER NOT NULL DEFAULT 0,
	transcript_bytes INTEGER,       -- compressed size; NULL when R2 holds no transcript
	created_at INTEGER NOT NULL     -- the relay's clock; retention counts from here
);
CREATE INDEX traces_task ON traces (repo, issue, started_at);
CREATE INDEX traces_run ON traces (repo, run_id, stage);
CREATE INDEX traces_created ON traces (created_at);

CREATE TABLE spans (
	trace_id TEXT NOT NULL,
	seq INTEGER NOT NULL,           -- order in the trace; 0 is the stage
	parent INTEGER,                 -- the parent's seq
	type TEXT NOT NULL,             -- stage | turn | tool | subagent
	name TEXT NOT NULL,
	ref TEXT,                       -- message ID or tool_use ID
	started_at INTEGER NOT NULL,
	duration_ms INTEGER NOT NULL,
	model TEXT,
	input_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, output_tokens INTEGER,
	cost_usd REAL,
	error INTEGER NOT NULL DEFAULT 0,
	input_preview TEXT, output_preview TEXT,
	lines TEXT NOT NULL,            -- JSON array: the transcript lines that hold its content
	PRIMARY KEY (trace_id, seq)
) WITHOUT ROWID;

ALTER TABLE steps ADD COLUMN trace_id TEXT;
```

- **R2:** binding `TRACES`, optional in `Env`. The key is `traces/<owner>/<name>/<trace id>.jsonl.gz`, worked out from the row and never sent by a client. `wrangler.jsonc` names no bucket, so Wrangler creates one on deploy.
- **`src/data/traces.ts`** holds the SQL. Each function takes an `Access`. `spans` has no `repo`, so it is always read through its trace. Spans are inserted from one JSON parameter with `json_each`, 500 at a time, because D1 allows 100 parameters per query.
- **`src/traces.ts`** holds the routes. `index.ts` sends the `PUT` on before it reads the body as text, so the body streams to R2. Without a bucket the answer says so, and the runner writes the artifact.

### Relay: reading
- `GET /api/repos/:owner/:repo/traces/:id`: the trace, its spans and the run's other traces.
- `GET /api/repos/:owner/:repo/traces/:id/transcript`: checks access, then streams the R2 object still compressed (`Content-Encoding: gzip` with `encodeBody: "manual"`, `Cache-Control: private`, `nosniff`).
- The task detail gives each step a `trace` (`stored`, `expired` or `missing`, with its ID) and adds the task's interrupted traces.
- `/api/activity` adds `links.trace` to `stage.finished` rows: the latest trace of the same repository, run and stage that started before the row. The runner's activity rows don't change.

### Relay: retention (`watchdog.ts`)
The existing pass takes up to 500 expired traces, deletes their R2 keys in one call (a missing key isn't an error), then deletes their spans and rows in one D1 batch.

### Console
- `src/data/traces.ts` (schemas, `traceQuery`, `transcriptQuery`) and new entries in `keys.ts`. The browser decompresses the transcript and picks a span's content by its `lines`. It is kept in the query cache, so later spans open at once.
- `src/views/Trace.tsx`, `src/components/trace/` and `src/lib/trace-tree.ts` (pure tree, filter and bar maths). Rows are virtualised with `@tanstack/react-virtual`.
- Content is always shown as text, never as HTML. Kept images are shown only for PNG, JPEG, GIF and WebP.
- The fixtures server seeds a trace with a nested subagent, an error, an interrupted one and an expired one.

### Export (`src/trace-export.ts`)
- `TRACE_EXPORT_URL` (var), `TRACE_EXPORT_HEADERS` (Worker secret) and `TRACE_EXPORT_PREVIEWS` (var, off). It runs in `ctx.waitUntil` after the spans are stored, as OTLP/HTTP JSON.
- Stages and subagents are `invoke_agent` spans, turns are inference spans, and tool calls are `execute_tool` spans. Cost has no attribute in the conventions, so it is sent as `feanor.cost_usd`.
- The conventions are still in development, so the attribute names live in one file.

### Documentation
README (Self-hosting: R2, both retention settings, images, export), the comments in `wrangler.jsonc`, and `AGENTS.md` ("Where things live", and `traces` in the relay's data modules).

## Decisions
- **Tokens and cost per turn: telemetry, not partial messages (changes an accepted answer).** The accepted plan was to turn on partial messages, share the stage's cost across turns by token use, and mark it `≈`. I tested both against a stand-in for the Claude API, with one subagent (Claude Code 2.1.358):

  | | Partial messages | Telemetry |
  | --- | --- | --- |
  | Output tokens, main session | Yes | Yes |
  | Output tokens, subagents | No (documented) | Yes |
  | Cost per request | No | Yes, and the four requests added up to the stage's total |
  | Risk to redaction | Text arrives in pieces, so a secret can be split across lines | None: no content |

  JOP-141 depends on subagents, so telemetry wins, and the `≈` estimate isn't needed. The fallback stays as accepted: input tokens per turn, everything else per stage.
- **Images (requester): a setting, off by default.** Read as "don't keep images unless turned on". It is in `factory.yaml`, where settings are today, because the runner removes images before anything reaches the relay.
- **Redact and build spans in the runner, not the relay.** Secrets never leave the job, and the relay does little work.
- **The browser unpacks the transcript, not the relay.** Unpacking several MB can exceed the 10 ms of CPU a Worker gets on Cloudflare's free plan, which self-hosters may use. The cost is one download of a few MB when a trace's first span is opened. Byte ranges per span can be added later without changing the stored format.
- **One R2 object per stage run**, as the issue asks. **Rows before objects** on upload and **objects before rows** on delete, so no object is left behind.
- **Upload after each stage, not live.** Simpler, and it meets "within a minute".
- **Retention (requester):** its own setting, 30 days.
- **Export (requester):** Feanor's redacted spans from the relay, not Claude Code's own export, so there is one redaction path and the destination's credentials never enter a job.

## Assumptions
- The prompt given to each stage is part of its trace. It includes the request and the conversation, which people with access to the repository can already see.
- When the relay has no bucket, the redacted transcript still goes in the artifact, because nothing else holds it.
- Limits: 200-character previews, 5,000 spans, 50 MB compressed, 100 KB of text before "Show all".
- D1 use is about 100 KB per stage run (150 spans). At 20 tasks a day and 4 stages each, 30 days is about 240 MB, within the free plan's 500 MB.

## Out of scope
- Live traces while a stage runs.
- Searching across traces, and dashboards built from spans.
- Replaying a run, linking findings to spans (JOP-142), and giving a trace to a retried stage (JOP-128).
- Screenshots of pull requests in R2.
- Deleting artifacts that already exist. They expire within 30 days of their run.
- Catching a secret that was deliberately disguised, such as reversed or encrypted.

## Validation
- **Redaction (8–11).** Unit tests for every form and format. An end-to-end test runs a fake `claude` that prints every secret in the job's environment, and an earlier App token, in each form. It then checks that none is in the spans, the unzipped transcript or the artifact. Another plants a value that redaction misses and checks that nothing is uploaded.
- **Spans (1–6).** Fixtures captured from real runs, then cleaned: several lines per turn, two result lines, nested and background subagents, no telemetry. Per-turn costs plus "Other requests" equal the stage's total.
- **Interrupted runs (7).** A test kills a fake stage, then runs the final step. One real run is stopped from the console.
- **Images (12).** The same fixture with the setting off and on.
- **Upload and access (13–16, 20–21).** Relay tests: another repository's trace is a 404 and R2 isn't read, a second write is refused, a relay without a bucket works. `data/layout.test.ts` still passes.
- **Retention (17–19).** Tests with the clock passed in: both stores are emptied, `0` keeps everything, and a failed R2 or D1 delete is finished by the next pass.
- **Console (22–25).** Tests for `trace-tree.ts` and the route, and a screen recording against the fixtures server.
- **Export (26–28).** Tests against a fake OTLP receiver, and one trace opened in Langfuse or Phoenix.
- The checks in `AGENTS.md` pass at every step.

## Delivery
1. **Redact transcripts and build spans in the runner.** Capture to disk, telemetry, redaction, images, spans and the final workflow step. The artifact now holds the redacted transcript and a spans file, which ends today's exposure for new runs.
   - Done when a real Feanor run's artifact has both files, with tokens and cost per turn, including a subagent.
2. **Store traces in the relay.** Migration, R2 binding, upload and read routes, access and retention. The runner uploads, and transcripts leave the artifact.
   - **Before merging:** R2 must be turned on for the Cloudflare account that hosts Feanor, and the Workers Builds token needs **Account → Workers R2 Storage → Edit** (Cloudflare's auto-created token has it; check it wasn't removed). Without them the hosted relay's deploy fails.
   - Done when a real run's trace is readable from the API within a minute.
3. **Show traces in the console.** The trace page, and the links from the task page, the Steps table and the Activity view.
4. **Export traces over OpenTelemetry.** Optional, and doesn't hold up JOP-141.
