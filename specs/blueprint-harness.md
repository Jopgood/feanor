# Blueprint presets, runner-enforced gates, a task budget and step tracing

## Summary
Part 1 of JOP-84: the harness that JOP-83 (bare model vs. blueprint) and Forge (JOP-86) need. A repository picks a blueprint preset (`pipeline` or `bare`) with one line. The runner, not the prompt, enforces the gates: no merges, spec approval, and the repository's own path rules. A task can have a budget. Every step writes a trace record to the relay's D1, and the console shows them per task. Data that changes on its own schedule (traces, spend) lives in D1. Data that changes with the code (blueprint, rules, gates, settings) stays in `factory.yaml`.

## Behavior

### Settings
1. Stages accept optional `model` and `effort`. The model comes from the stage, then the worker's frontmatter, then `agentDefaults.model`, then `sonnet`. Effort comes from the stage, then `agentDefaults.effort`, and is otherwise unset. When effort is set, the runner passes it as `--effort`.
2. One function, `resolveSettings(def, stageName)`, returns `{preset, model, effort, budget_usd}` for a run. Every caller uses it, so a later org-level settings layer in the relay can sit between Feanor's defaults and the repository's file.

### Presets
3. Presets are files, `presets/<name>.yaml`, each holding one blueprint. They're found through the two roots, so a repository can add its own or replace one of Feanor's.
4. `blueprint: { preset: bare }` picks a preset. With no `preset:` the preset is `pipeline`. An unknown preset fails the run with an error that names it.
5. The repository's other `blueprint:` keys merge over the preset. Top-level keys replace the preset's. `stages` merges by stage name: a stage named in both gets its fields merged, the repository's field winning, and `to` is replaced whole. A stage that's only in the repository's file is added.
6. Switching between `pipeline` and `bare` is one line. `stages: { bare: { model: sonnet } }` changes the bare model.
7. `pipeline` is today's blueprint (triage, spec or implement, breakdown, handoff), moved out of Feanor's `factory.yaml`, with `gate: approval` added to spec's routes to `implement` and `breakdown`. Feanor's own `factory.yaml` sets no `blueprint:` beyond what it needs.
8. A repository whose `blueprint:` already gives `start` and `stages` in full keeps working, and its stages merge over `pipeline`'s.
9. `bare` has one stage, `bare`, which starts at the start and routes only to `end`. Its worker, `workers/bare/worker.md`, has an empty system prompt, and the stage's model is `opus`. Its prompt is short: do this issue, follow the repository's `AGENTS.md`, open a draft pull request, ask the requester only for product decisions. The runner's rules and result format are still appended. It can `wait`. Its `message` is the final report, and its output is `pr`.

### Merge gate
10. The factory never merges, even when the requester asks.
11. Every `claude` run gets `--settings` with a `PreToolUse` hook on `Bash`. The hook blocks `gh pr merge`, `gh api` calls whose path ends in `/merge` or `/merges`, and `git push` whose target is the default branch: an explicit `<branch>`/`HEAD:<branch>` refspec, or a bare push while on the default branch. A blocked call returns an error to the model that says merging is the requester's job.
12. After each run, the runner compares the default branch's head with the head it recorded before the run. It also lists pull requests merged since the run started whose `merged_by` is the bot. If either has changed, the runner stops the task (`stopped: true`), records the result `gate:merge`, and tells the requester which commit or pull request it found. It reverts nothing.
13. The docs recommend branch protection on the default branch. The runner doesn't require it.

### Approval gate
14. A route can carry `gate: approval`. The runner passes it only if the newest requester entry after the stage's last wait is an explicit approval: the console's Approve button, or a reply that is "approved" once capitals and punctuation are ignored.
15. When the model picks a gated route without that approval, the runner makes the stage wait instead. It records the result `gate:approval`, and asks the requester to approve, with an "Approve" option.
16. Any reply other than an approval is feedback, and the stage re-runs on it as today.

### Repository rules
17. `blueprint.rules` is a list of `{name, changed: [glob], require: [glob]}`. A rule fails when the diff touches a file matching `changed` and no file in the diff matches `require`.
18. After any stage whose outputs include `pr`, the runner reads that pull request's changed files and checks every rule.
19. A failure makes the stage wait, with result `gate:rule:<name>`. The message names the rule and the files that triggered it. The requester's reply re-runs the stage, and its prompt includes the failure.
20. Rules judged by a model are out of scope.

### Budget
21. `blueprint.budget_usd` sets a budget per task. It's off when unset, and neither preset sets one.
22. Before each run, the runner gets the task's cost so far from D1. If cost so far plus an estimate is over the budget, it stops before running. The estimate is the highest cost of that stage earlier in this task, or $0 the first time. Stopping means the task waits with result `gate:budget` and a message giving spend, budget and estimate. The options are "Raise the budget to $N", where N is the next whole dollar above cost plus twice the estimate, and "Stop".
23. A reply that matches `raise the budget to $N` (any capitals, `$` optional, decimals allowed), with N above the spend, sets a budget override for the task in D1 and resumes the stage. Any other reply re-asks and leaves the task where it is.
24. Each run also gets `--max-budget-usd` set to what's left of the budget, so one run can't go over by much.

### Tracing
25. Every finished run of a stage, including failed and gated ones, posts one record to the relay: `{issue, linear, stage, run_url, preset, worker, model, effort, budget_usd, cost_usd, started_at, duration_ms, result, questions}`. `result` is the route taken, `wait`, `failed` or `gate:<name>`. `questions` is 1 when the stage waited with a question for the requester, otherwise 0. The settings fields are the ones the run actually used.
26. The relay stores the record in a D1 table, `steps`, keyed by the calling repository (from the OIDC token) and the issue. Totals are sums over the records.
27. The state comment keeps its current fields as the resume point. `runs` stays `{url, stage}`, and `cost_usd` stays the running total.
28. The `/api` task detail returns the task's step records. The console's task view shows a table of steps: stage, model, effort, cost, time and result, with totals.
29. Without a relay (`FEANOR_RELAY_URL` unset), no traces are written. The budget then uses the state's `cost_usd` and estimates $0.

## Technical design
- **Schemas** (`.factory/runner/schemas/blueprint.ts`): `Stage` gets `model`, `effort` and `gate` on `Route`. `Blueprint` gets `preset`, `budget_usd` and `rules`. `FactoryFile.agentDefaults` gets `effort`. New `schemas/step.ts` holds `StepRecord`, which the runner and the relay share.
- **Runner** (`.factory/runner/run-stage.ts`, split where it grows):
  - `loadFactory` resolves the preset with the existing resolver and merges with a new `mergeBlueprint(preset, mine)`. `mergeFactory` keeps doing the top level.
  - `resolveSettings` lives in `settings.ts`.
  - `runClaude` takes the settings, adds `--effort`, `--max-budget-usd` and `--settings <hooks.json>`, and returns `started_at` and `duration_ms`.
  - New `gates.ts` holds the pure, tested functions `isApproval(text)`, `approvalGiven(state, stage)`, `checkRules(rules, files)`, `parseBudgetRaise(text)`, `overBudget(spent, estimate, budget)` and `detectMerge(before, after, merged)`. `chooseNext` stays pure, and the gate check wraps it in `main`.
  - New `hooks/block-merge.ts` is the `PreToolUse` hook. It reads the tool input on stdin and exits 2 with a reason to block. `hooks/settings.json` registers it.
  - `report("trace", record)` posts the step record. `GET /runner/steps?issue=N` reads the task's records and any budget override for the budget check.
- **Relay**: migration `0003_steps.sql` adds `steps` (id, repo, issue, linear, stage, run_url, preset, worker, model, effort, budget_usd, cost_usd, started_at, duration_ms, result, questions) indexed on `(repo, issue)`, and `budgets` (repo, issue, budget_usd). `runner.ts` adds `POST /runner/trace`, `GET /runner/steps` and `POST /runner/budget`, with the same OIDC authentication and repository scoping as the other routes, bodies parsed with `parseBody`, and rows read through `db.ts`. `api.ts` task detail adds `steps`.
- **Console**: `console/src/lib/api.ts` gets the `Step` type. `views/Tasks.tsx` gets a steps table, using the shadcn `table` component. The fixtures server seeds steps.
- **Files**: `.factory/presets/pipeline.yaml`, `.factory/presets/bare.yaml`, `.factory/stages/bare.md` and `.factory/workers/bare/worker.md`. `factory.yaml` drops the inlined blueprint. The README documents presets, gates, rules, budget and branch protection.

## Decisions
- **Presets as files through the two roots, instead of named blueprints built into the code**: repositories can add their own, and Forge can write them. (Requester: recommendation.)
- **Merge gate as a hook plus a check after the run, instead of narrowing the token**: the token must still push branches. The hook prevents most merges, and the check catches anything that gets past it. Nothing is reverted, because a revert is itself a write to the default branch. (Requester: recommendation.)
- **Approval as a gate on routes, instead of hard-coding the spec stage**: any blueprint can gate any route. (Requester: recommendation.)
- **Budget estimate from the stage's highest earlier cost, plus `--max-budget-usd`**: it's simple, and the per-run cap bounds a bad estimate. (Requester: recommendation.)
- **Path rules, not rules a model judges**: they're deterministic and testable. (Requester: recommendation.)
- **Traces and spend in D1, not the state comment**: a comment holds at most 65,536 characters and can't be queried across tasks. The state comment stays as the resume point. (Requester: storage comment.)
- **Four delivery steps**: each step is reviewable and ships something useful alone. (Requester: recommendation.)

## Assumptions
- The budget override for a task is stored in D1 (`budgets`), not in the state comment, because it's spend-related and the requester's rule puts spend in D1.
- Without a relay, tracing is off and the budget falls back to the state's `cost_usd` (behavior 29).
- `effort` has no default, so today's runs keep the CLI's default effort.
- A stage that waits with no question (for example a failure that asks for a retry) counts `questions: 0`. Only a non-failed `wait` counts 1.
- A merge found after the run stops the task (`stopped`) rather than waiting, so a reply doesn't resume it. The requester restarts it with a mention.
- `bare` creates no Linear sub-issues and has no handoff.
- The `/api` task list keeps only `costUsd`, and only the detail returns `steps`, so the list's GitHub reads stay as they are.

## Out of scope
- The leader and its toolbox of steps (JOP-84 part 2).
- Moving the rest of task state to D1.
- An org-level settings layer in the relay. Only the `resolveSettings` seam is built.
- Rules judged by a model, and requiring or setting up branch protection.
- Charts or cross-task views of traces in the console.

## Validation
- `run-stage.test.ts` and a new `gates.test.ts`:
  - preset resolution and merge (behaviors 3–9), and settings precedence (1–2)
  - the hook's block and allow cases for each merge command form (11)
  - merge detection stopping the task (12)
  - approval passing and refusing (14–16)
  - rule checks with globs (17–19)
  - budget stop before a run and the raise parsing (22–24)
  - `--effort`, `--max-budget-usd` and `--settings` in the args (1, 11, 24), using `FACTORY_CLAUDE_BIN` with a fake `claude`
- `runner.test.ts` in the relay: `/runner/trace`, `/runner/steps` and `/runner/budget`, covering auth, repository scoping and bad bodies (25–26, 23). `api.test.ts`: the detail returns `steps` (28).
- Console: `pnpm --dir console test`, plus a screenshot of the steps table on the fixtures server (28).
- All checks in `AGENTS.md`.
- After step 2: a run on a test issue with `preset: bare` opens a pull request through one stage.

## Delivery
1. **Tracing.** Stage `model`/`effort`, `resolveSettings`, `--effort`, the `steps` D1 table, `POST /runner/trace` and `GET /runner/steps`, the trace post after every run, `/api` `steps`, and the console steps table. Behaviors 1–2 and 25–29.
2. **Presets and `bare`.** Preset files, `mergeBlueprint`, the `bare` stage, worker and prompt, `factory.yaml` slimmed down, and docs. Behaviors 3–9.
3. **Merge and approval gates.** The hook and `--settings`, merge detection after the run, `gate: approval` on routes and in the pipeline preset. Behaviors 10–16.
4. **Budget and repository rules.** `budget_usd`, the stop before a run, `--max-budget-usd`, the raise reply and `budgets` table, and rule checks after a `pr` output. Behaviors 17–24.
