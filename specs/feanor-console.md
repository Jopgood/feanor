# Feanor console (JOP-36)

## Summary
A web console for watching and steering the factory, so tasks no longer have to be followed through GitHub comments and Actions logs. It reads task state from the hidden state comment on each tracking issue and runs from the GitHub Actions API, and it acts through `repository_dispatch` events. **Local only for now**: it runs on the developer's machine against this repo. Hosting and Cloudflare Access come later. (Superseded: the relay Worker now hosts it behind "Sign in with GitHub"; see `specs/console-all-repositories.md`.) The look is shadcn (Vite, React, shadcn/ui, Geist and Geist Mono), matching the mock: left sidebar (Tasks, Blueprint, Automations, Runs), task list on the left, task detail on the right with stage progress, thread, an Outputs panel and the gate box.

## Behavior
1. **Tasks list.** Lists every task (each issue with a state comment), newest activity first. Tabs: All, Waiting on you, Running, Failed, Done, each with a count. A search box filters by title or issue number. Each row shows issue number, status badge (amber Waiting, blue Running, red Failed, green Done), title, source (Linear or GitHub), stage and relative time.
2. **Status derivation.** Done = `state.done`. Waiting = `state.waiting` set and no failure. Failed = last stage failed (new `state.failed`, see design). Running = otherwise open, and a factory run is in progress for the issue. A task that is open, not waiting and has no run in progress shows as Failed ("run died").
3. **Task detail.** Selecting a row shows title, `#issue · source · requested by · N runs`, stage progress bar (spec, implement, review, handoff, taken from the blueprint, with triage shown first as in the mock; each segment green done, amber waiting, blue running, red failed, grey pending), the conversation thread (requester and `Factory · <stage>` messages, markdown rendered), and an Outputs panel (stage outputs as label/value, branch, pull request link, list of runs with links). "Open in Linear" appears when the task has a Linear link.
4. **Gate.** When a task is waiting, show "The `<stage>` stage is waiting on you" with the latest question, a reply box and two buttons. "Send reply" dispatches `console-reply` with the text. "Approve spec" (label follows the stage: "Approve spec" for spec, "Approve" otherwise) dispatches `console-approve`; the runner treats it as a reply of `approved`. Empty replies are rejected. Buttons disable while the request is in flight, and the thread updates on the next poll.
5. **Failure.** A failed task shows the stage error and a "Retry stage" button that dispatches `console-retry`. The runner re-runs that stage with the same inputs. The cost counts toward `cost_usd`. No retry limit.
6. **Stop.** Any Running task has a "Stop task" button. It dispatches `console-stop`; the Worker also cancels the in-flight Actions run through the API. The task state gets `stopped: true` and no further stage starts. A reply or retry clears it. A stopped task shows as Failed with the message "Stopped from the console".
7. **Blueprint.** Read-only view of stages and workers from `.factory/factory.yaml`, `stages/` and `workers/`: each stage with its worker, routes and instructions.
8. **Automations.** Lists `.factory/automations/*/automation.md` with display name, trigger provider and event, and an On/Off badge. A new optional `enabled:` frontmatter field (default true) drives the badge. The runner's `resolveTask` ignores events for an automation with `enabled: false`. Toggling stays a git edit.
9. **Runs.** A table of recent workflow runs (the last 50): status, stage, task, duration, started, link. Stage and task come from the run name `factory #<issue> <stage>`, which this change adds to `factory.yml` through `run-name`. For example `factory #9 spec`. Runs without that name show `-`.
10. **Polling.** The console polls every 10 seconds, pauses while the tab is hidden, and keeps the selected task and reply draft across polls. A stale or failed poll shows a quiet "offline" indicator and keeps the last data.
11. **Actor.** Actions are attributed to the requester. Locally the identity comes from the `CONSOLE_USER` env var and is written into the event payload and the thread entry (`<user> (in console): ...`). If unset, actions are refused with a clear message.
12. **Errors.** A GitHub API failure (rate limit, bad token) shows an error banner with the message. It never shows the token. The browser never receives the GitHub token.

## Technical design
- **`console/`**: Vite + React + TypeScript + shadcn/ui, Geist and Geist Mono, Tailwind tokens from the mock (background white, sidebar #FAFAFA, border #E4E4E7, text #09090B, muted #6B6B74, primary #18181B, 8 to 12px corners). A lockfile (`pnpm-lock.yaml`) is committed. Views: Tasks, Blueprint, Automations, Runs. Dev server proxies `/api` to the Worker.
- **`.factory/runner/state.mjs`** (new, side-effect free): `STATE_MARKER`, `readState`, `writeState`. `run-stage.mjs` imports and re-exports them, so its behavior and tests are unchanged. The Worker imports `readState` from here.
- **Relay Worker (`.factory/relay/src/`)**: new `api.js` routes under `/api`, kept apart from the signed webhooks `/linear-agent`, `/github` and `/error-monitor`:
  - `GET /api/tasks`, `GET /api/tasks/:issue`: list issues, read state comments with `readState`, derive status (behavior 2), join with runs.
  - `GET /api/runs`, `GET /api/blueprint`, `GET /api/automations`: from the Actions API and the repo contents API (`.factory/` at the default branch).
  - `POST /api/tasks/:issue/reply | approve | retry | stop`: validate, then send `repository_dispatch` (`console-*`); `stop` also calls `POST /actions/runs/:id/cancel` on the in-flight run for that issue.
  - Requests are accepted only from localhost (`Host`/`Origin` check) and need `CONSOLE_USER`. Secrets stay in the Worker: GitHub calls use installation tokens minted from the GitHub App's secrets in `.dev.vars` under `wrangler dev`, for the repository named by `?repo=`, `GITHUB_REPO` or the first linked one (`specs/retire-single-mode.md`).
- **`.github/workflows/factory.yml`**: add `console-reply`, `console-approve`, `console-retry`, `console-stop` to the `repository_dispatch` types. Add `run-name: factory #${{ github.event.client_payload.issue || github.event.issue.number }} ${{ ... }}` (stage unknown at start, so the runner updates the displayed stage in state; see assumption). The `console-stop` event must not queue behind the running job: it runs in a separate light job outside the `factory-<issue>` concurrency group that only writes `stopped`.
- **`run-stage.mjs`**:
  - `resolveTask`: handle `console-reply`, `console-approve` (reply `approved`), `console-retry` (re-run `state.failed.stage`), `console-stop` (set `stopped`, exit). Replies from the console count as addressed to the factory (no `@factory` mention needed).
  - On stage failure, write `state.failed = { stage, error }` instead of leaving the task stuck in `waiting`.
  - `enabled: false` automations are skipped.
- **Tests**: add node tests for `state.mjs`, the new `resolveTask` cases, status derivation, and the API routes (mocked `fetch`). Add a CI step for console build and typecheck.
- **Run locally**: `pnpm dev` in `console/` plus `wrangler dev` in `.factory/relay`, documented in `console/README.md`.

## Decisions
- **Local first vs hosted now.** Local first, because the requester said so and "runs locally against this repo" is the done criterion. The Worker is already the API, so hosting later only adds the static asset binding and Access JWT verification.
- **Stop: cancel the run and mark state vs mark only.** Both. Cancelling halts spend now, and the flag keeps the next stage from starting.
- **Approve: own event vs comment text.** Own event (`console-approve`), mapped to the reply `approved`, so it takes the same runner path as typed approval but is distinguishable in the log.
- **Event family vs reusing `linear-comment`.** New `console-*` events, because a Linear comment event assumes a Linear thread.
- **Automation on/off: file exists, `enabled:` field, or console commits.** `enabled:` frontmatter (default true), read-only in the console.
- **Runs: run-name convention vs parsing state.** Run-name convention `factory #<issue> <stage>` per the requester, so the table needs no state lookups.
- **Shared `readState`.** Moved to `state.mjs`, so the Worker avoids the runner's side effects.
- **No database.** The state comment plus the Actions API is the source. Revisit only if reads prove too slow.
- **Polling at 10 s.** No websockets for now.

## Assumptions
- Tasks are found by listing repo issues that carry a state comment; cap at the 100 most recently updated, one page of comments per issue. Revisit if slow.
- The run name carries the issue and the trigger, not the stage that is running at the time: `run-name` is evaluated before the runner knows the stage. So the Runs table takes **stage** from the state's `runs` list (run URL to stage recorded by the runner, a small addition to state: `state.runs` entries become `{url, stage}` while old string entries still parse). The run name is `factory #<issue> <event>`; the requester's wording "small run names" is met by the issue number in the name.
- Access control: `CONSOLE_ALLOWED_EMAILS` is deferred to the hosting change. Locally, the localhost-only guard and `CONSOLE_USER` stand in.
- The mock's "New task" button and the "..." menu are shown but not wired (disabled). The repo switcher works (see `specs/console-all-repositories.md`). The mock's tabs omit Failed; the brief's tabs (with Failed) win.
- "Retry stage" and "Approve" are available on any waiting or failed task regardless of stage.
- Desktop layout only (about 1280 px and up).
- Websockets or push updates are a planned follow-up, not in this change.
- Per the requester, items out of scope below can come into scope later.

## Out of scope
- Hosting the console on the Worker, Cloudflare Access and `CONSOLE_ALLOWED_EMAILS` enforcement.
- Toggling automations, editing the blueprint, creating tasks from the console ("New task").
- Multi-repo support, a database, mobile layouts.
- Websockets or push updates (planned next).

## MCP later
- The console operations (list tasks, reply, approve, retry, stop, read blueprint, automations and runs) sit behind one Worker API that does not depend on the UI.
- Each operation could become an MCP tool later, calling the same API.
- Authorization stays in the Worker, so an MCP client gets the same checks as the console.
- Nothing MCP-specific is built now. An MCP server is a separate follow-up.

## Validation
- `node --test .factory/runner/*.test.mjs` and `node --test .factory/relay/src/*.test.js` pass with new tests for behaviors 2, 4 to 6, 8, 9 and 11 (state derivation, `resolveTask` for each `console-*` event, `enabled: false`, stop flag, retry, API validation).
- Console build and typecheck pass in CI.
- End to end against this repo with `wrangler dev` and `pnpm dev`: the Tasks view shows the real tasks of this repo; a reply, an approve, a retry (on a seeded failed task) and a stop (on a running task) each take effect, confirmed by the resulting state comment and Actions run.
- Screenshots of Tasks (each tab), task detail with gate, failure, Blueprint, Automations and Runs, captured with a headless browser against seeded fixture tasks plus one real task, attached to the implementation pull request.
