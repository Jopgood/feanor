# Measure reviews and learn from feedback

Part of JOP-142. The requester accepted every recommendation in the interview (December 2026).

## Summary
The review stage stores its findings, but nothing records what happened to them. This change gives every finding an outcome and records the requester's review comments. The console shows the resulting measures per repository and preset. An eval replays past pull requests with known bugs, so a change to the review can be tested before it ships. A weekly job turns recurring feedback into pull requests that propose rules for `REVIEW.md` or `AGENTS.md`. No review has completed yet, so that is fixed first.

## Behavior

### Reviews that finish
1. The review stage's `budget_usd` is $10 in both presets, up from $3.
2. When a review fails, the reason names the cause. A run stopped by its budget says so, with the amount spent, instead of "`claude` did not finish cleanly" or "the regressions lens has no report".
3. A review stopped by its budget is not tried again, because the same budget would stop it again. Other failures are still retried once.

### Outcomes
4. **A finding's outcome** is `fixed`, `wrong` (marked wrong), `unimportant` (didn't matter) or `open`. A bug carried through several rounds is one finding, the one first reported. Rejected findings get no outcome.
5. **Outcomes set by the factory:**
   - A later review checks a bug again and no longer finds it real: `fixed`.
   - The same, but the implement run said it changed nothing for that bug: `wrong`.
   - An implement run names the commit that fixed it, and that commit is on the pull request's branch: `fixed`. If a later review still finds the bug real, it goes back to `open`.
6. **Outcomes set by a person:**
   - They reply on the pull request in their own words. The stage that handles the reply records `wrong` or `unimportant`, linked to the comment. An unclear reply records nothing.
   - They pick any outcome in the console, with an optional note. Anyone who can push to the repository can do this.
7. **Which one wins:** the latest outcome set by a person. Without one, the latest set by the factory. Every change is kept as history.
8. **At merge,** a finding with no outcome, or with `open`, reads "Left open at merge". It can still be corrected in the console. If the pull request is closed without merging, its findings read "Closed without merging" and count in no rate.
9. Resolving a thread on GitHub sets nothing.

### Review comments
10. Every comment and review summary with text, left by an owner, member or collaborator on a pull request Feanor opened, is recorded once. It holds the text, author, file and line, the link, the task, and the finding it replies to, if any.
11. When a run handles a comment, the comment also gets what changed (or why nothing did), the commit and the run's trace.
12. Comments that never started a run, such as those left after the merge, are picked up by the weekly job.
13. Known secrets and common token formats are redacted before the text leaves the job. The text is kept as long as the findings, and only people who can push to the repository can read it.
14. Findings and comments link to their trace. Once the trace is deleted (after 30 days by default), the link reads "Trace expired".

### Measures in the console
15. Each repository has a **Reviews** page. It shows the measures below for each preset, over 30 days, 90 days or all time, by merge date. Each rate shows its counts, such as "3 of 8", and reads "No data" when the total is 0.

| Measure | Definition |
|---|---|
| Action rate | `fixed` ÷ all confirmed bugs on merged pull requests |
| Wrong-finding rate | `wrong` ÷ the same total |
| Didn't matter, left open | the rest of the same total |
| Rounds to pass | the median number of completed reviews until one had no open bugs, and how many pull requests never got there |
| Passed in one round | pull requests whose first completed review had no open bugs ÷ those with a completed review |
| Reverted after merge | reverted ÷ merged pull requests that were reviewed |
| Not fully reviewed | merged pull requests with no completed review ÷ merged pull requests with any review, failed ones included |

16. Nits and pre-existing problems have the same outcome shares, in a separate table. They are never in the headline rates.
17. Rounds are counted up to the end of the pull request's first round of reviews. Reviews of a later follow-up don't add to them.
18. A pull request is **reverted** when a commit on the default branch says "This reverts commit <its merge commit>" or "Reverts <repository>#<number>", within 90 days of the merge. A later bug fix doesn't count.
19. A task's page lists its findings and recorded comments. Each finding has its outcome, who or what set it, and a control to change it.
20. Merges and reverts show up within about an hour.

### The incident eval
21. One command replays a review over each case and prints a report:
    ```bash
    node .factory/runner/eval.ts --preset pipeline
    ```
    `--case <id>` runs one case. `--set review.quorum=3` changes one setting; a second `--set` is refused. A changed lens or prompt is picked up from the working tree. `--compare <report>` shows the difference from an earlier run.
22. The same command can be started by hand from GitHub Actions. Nothing starts it automatically.
23. **Each case gets one review** of the pull request's original diff. There are no fix rounds, and nothing is posted, pushed or stored in the relay.
24. **Nothing from after the case is on disk.** The review sees a clone that ends at the case's head commit, and `AGENTS.md` and `REVIEW.md` as they were at its base. `--rules <folder>` uses other rule files instead, to test a rule change, and the report says so.
25. **A separate judge run** compares the findings with the known bugs. It alone sees the fix.
    - **Caught:** a confirmed bug has the same root cause as a known one.
    - **Near miss:** the bug was found but voted down, or confirmed only as a nit. It isn't a catch, and is listed separately.
    - Every other confirmed bug is marked `plausible` or `wrong`, with a reason.
26. **You can overrule the judge:** edit `verdicts.json` in the report folder and run the command with `--rescore <folder>`. This costs nothing.
27. **The report** gives, per preset: known bugs caught, near misses, the wrong-finding rate, and cost and time in total and per case. It also records the commit, settings, model and rules used.
28. **Spending:** at most $50 per eval (`--budget` changes it), judge included. Each review also keeps its preset's own limit. When the money runs out, the remaining cases are listed as "not run" and are left out of the rates.
29. A failed review is reported as "failed", never as a miss.

### Proposed rules
30. A repository opts in with a switch on its Reviews page, off by default. Once a week, the relay starts the job for each one that is on. **Propose now** on the same page starts it at once.
31. The job reads the recorded comments and the findings a person marked `wrong` or `unimportant`. It proposes a rule only when all of these hold:
    - the same point comes from at least two pull requests;
    - neither `REVIEW.md` nor `AGENTS.md` covers it already;
    - at least one of its sources was in no earlier proposal, so a rule you closed doesn't come back without new feedback.
32. The result is one draft pull request that changes only `REVIEW.md` or `AGENTS.md`. Its description lists each rule with links to every comment or finding behind it. With nothing to propose, no pull request is opened.
33. While a proposal is open, the job does nothing for that repository.
34. The first run for a repository also imports its past review comments.

### OpenTelemetry
35. When `TRACE_EXPORT_URL` is set, each outcome is also sent there, attached to the trace of the review that found it. This includes "left open" once a merge is seen. The finding's title and the note are sent only with `TRACE_EXPORT_PREVIEWS`. A failed export behaves as it does for traces.

## Technical design

### Getting reviews to finish (runner)
- `presets/pipeline.yaml`, `presets/bare.yaml` and the README table: `budget_usd: 10`.
- `schemas/claude.ts`: `ResultLine` gains `subtype`. `runClaude` returns it, and `finish` in `review-run.ts` checks it before the files. `error_max_budget_usd` is the budget stop ([docs](https://code.claude.com/docs/en/agent-sdk/agent-loop.md#turns-and-budget)).
- `fail` in `review-run.ts` skips the second attempt for a budget stop.

### Relay: tables (`migrations/0012_review_outcomes.sql`)
- **`reviews`** gains `preset`, `trace_id` and `settings` (JSON: model, effort, lenses, verifiers, quorum, budget). All are null on older rows, which the console groups as "Unknown preset".
- **`finding_outcomes`**, append-only: `id`, `review_id`, `seq` (the finding as first reported), `outcome`, `source` (`review`, `implement`, `reply`, `console`), `set_by`, `note`, `commit_sha`, `comment_id`, `trace_id`, `created_at`. One outcome per finding and comment, so a repeated run adds nothing. It has no `repo`, so like `findings` it is reached only through its review.
- **`review_comments`**: key `(repo, kind, github_id)`, where `kind` is `review` or `line`. Also `pr`, `issue`, `author`, `path`, `line`, `body`, `url`, `review_id` and `seq` of the finding replied to, `created_at`, and the answer: `result` (`changed` or `unchanged`), `note`, `commit_sha`, `trace_id`.
- **`pull_requests`**: key `(repo, pr)`, with `issue`, `state`, `merged_at`, `merge_sha`, `reverted_at`, `reverted_by`, `checked_at`. `saveReview` adds the row, for failed reviews too.
- **`rule_proposals`** and **`rule_sources`** (`migrations/0013_rule_proposals.sql`): each proposal's pull request and state, its rules, and the comments and findings behind each rule. **`review_settings`** holds the opt-in and the last weekly run, per repository.

### Relay: code
- `data/outcomes.ts`, `data/review-comments.ts`, `data/pull-requests.ts` and `data/proposals.ts`, all taking an `Access`.
- `measures.ts`, pure: the definitions in behaviors 15–18 over plain rows, so they are tested without a database.
- `pull-watch.ts`, called by the existing cron. At most hourly per repository, it reads the pull requests that are still open and the default branch's new commits, using the installation token. Each pass is capped, oldest check first, and one repository failing doesn't stop the others.
- `/runner` routes, for the token's repository only:
  - `POST /runner/outcomes`: outcomes;
  - `GET` and `POST /runner/feedback`: the pull request's findings and unanswered comments; new comments and answers;
  - `GET` and `POST /runner/proposals`: what the weekly job reads, and what it opened.
- `/api/repos/:owner/:name` routes:
  - `GET reviews?days=`: the measures;
  - `GET tasks/:issue/reviews`: findings, outcomes and comments;
  - `POST findings/:review/:seq/outcome`;
  - `PUT review-settings` and `POST proposals`.
- The cron sends a `review-proposals` dispatch. Caller workflows list no dispatch types, so no repository's workflow changes. A runner from before this change ignores it.

### Runner: recording
- `store` in `review-run.ts` sends the preset, settings and trace ID with a review, then the outcomes from behavior 5.
- `lineCommentBody` ends with a hidden marker holding the finding's review ID and `seq`. A reply is matched to its finding through that marker on the comment it answers, and only when a bot wrote that comment.
- `Fix` gains an optional `commit`. The runner checks that it is on the pull request's branch before sending it.
- **When a review starts a run,** `run-stage.ts` posts its redacted comments before any stage runs, even when the task is stopped. Stages then get a section from the runner, as review sections work today, with the open findings and unanswered comments. It asks for two outputs, `outcomes` and `comments`. Triage gets the section too, because a reply that only says "this is wrong" can end the task there.
- New modules: `feedback.ts` (I/O) and `outcomes.ts` (pure).

### Runner: the eval
- `eval.ts` (the command), `eval-score.ts` (pure: scoring and comparing), `schemas/eval.ts`, `types/eval.ts`.
- `review-run.ts`: the part of `start` that builds the working folder and the agents becomes a function that takes a base, a head and the texts. The stage and the eval both call it, so the eval tests the real review.
- Cases are in `evals/review/<id>.yaml`: the pull request, base and head commits, its title and description, the request, and each known bug with its cause and fix commit. `--cases` takes another folder. A case, a run and a judge are separate parts, so JOP-83 can reuse them.
- `.github/workflows/review-eval.yml`: manual start only. It uploads the report folder as an artifact and shows the table in the job summary.
- **First cases.** I checked that each bug is in the pull request's own diff or final code:

| Pull request | Known bug | Fixed in |
|---|---|---|
| #106 | `deps.fetch(…)` calls Workers' `fetch` as a method, so every Add a project route fails | #133 |
| #106 | It requires a webhook event GitHub never lists, so a warning can't be cleared | #139 |
| #79 | An unquoted `run-name` is cut at ` #`, so Stop finds no run to cancel | #139 |
| #87 | The console session lasts a week, but GitHub's token expires after 8 hours | #139 |
| #24 | All the work is done before Linear is answered, so its 5-second timeout can cancel a start | #131 |
| #30 | A relay report that fails on the network is never retried (weaker: partly a network fault) | #138 |

### Runner: proposals
- `proposals.ts`, called by `run-stage.ts` for `review-proposals` before it looks for a task, since the job has no tracking issue.
- Steps: import missing comments, stop if a proposal is open, run `claude`, check the result, open the pull request, and report it to the relay.
- The `claude` run has the same limits as a review run: no tokens, no push, no `gh`. It edits the two files in a separate worktree and lists each rule with its sources.
- The runner checks behavior 31's counts, that every source exists, and that only those two files changed. It drops a rule that fails, and opens nothing if the files can't be matched to the remaining rules.

### Console
- `data/reviews.ts`, a `reviews` route and nav entry, `views/Reviews.tsx` and `components/reviews/`, using shadcn's `table`, `select`, `switch` and `empty`. The period is in the address.
- The task page gets the findings and comments. The fixtures server gets seeded reviews with every outcome.

### Export
- `trace-export.ts` sends one zero-length span per outcome, holding a `gen_ai.evaluation.result` event ([convention](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/registry/events/gen_ai.evaluation.result.md)). It is a child of the review's stage span. For that, the stage span's ID is derived from the trace ID instead of being random. The names go in `trace-attributes.ts`.

## Decisions
1. **Fix the review first,** over building on it as it is. Six of six attempts failed. Four logged the $3 limit; the cause of the other two isn't confirmed, and behavior 2 will show it.
2. **Outcomes from a person's words or the console,** over fixed commands or reactions. Nothing new to learn, and an unclear reply can't be counted wrongly.
3. **Every outcome change is kept,** over one column that is overwritten. The proposals need the reasons, and an automatic outcome can't erase a person's.
4. **The relay checks GitHub hourly for merges and reverts,** over new webhooks. Webhooks would need every self-hoster to change their GitHub App's events. The cost is up to an hour's delay.
5. **The runner records comments, not the webhook.** The runner already has the redaction and reads the comments. The weekly job covers the ones no run saw.
6. **Eval cases in the repository, eval reports outside it.** Cases are reviewed like tests. Reports are artifacts, and a pull request that tunes the review quotes its table.
7. **Rules as they were at the case's base commit,** over today's. Today's `AGENTS.md` was partly written in response to these bugs.
8. **The opt-in is a console switch in D1,** over `factory.yaml`. In this repository that file is also Feanor's default, so opting in there would opt in everyone.
9. **Outcomes are exported as spans,** over OTLP logs. Langfuse accepts [traces only](https://github.com/langfuse/langfuse-docs/blob/main/content/faq/all/opentelemetry-logs-metrics-span-links.mdx).
10. **No separate knowledge store.** Rules live in `REVIEW.md` and `AGENTS.md`, and the feedback behind them in D1.
11. **This doesn't wait for JOP-112.** Reviews and steps are already keyed by repository and issue.

## Assumptions
New choices, not covered by the interview:

- A budget stop isn't retried (3).
- A bug the implement run left unchanged, and the next review then rejects, counts as `wrong`, not `fixed` (5).
- A person's outcome is never replaced by an automatic one (7).
- Triage can record outcomes too, not only the implement run (6).
- Pull requests closed without merging count in no rate (8).
- Reverts are looked for during 90 days after the merge (18). One with a rewritten commit message is missed.
- Near misses aren't catches (25).
- The proposal job runs on `opus` with a $2 limit per run.
- Links to a rule's sources are in the pull request, not in `REVIEW.md`, to keep that file short.
- A review comment on a proposal pull request doesn't start a run. Edit its branch, merge it or close it.

Known limits:

- I couldn't read JOP-83 or JOP-85, so the overlap with them is unchecked.
- With $10 per run, a task's reviews can cost up to $30, or $60 if every one also fails once for another reason.
- With five cases, one extra catch is a hint. Repeat the run before keeping a change.
- This repository is public, and the review's agents have `Bash`, so the eval can't fully rule out one looking up a fix online. The prompt forbids `gh`, and the hook blocks it.

## Out of scope
- Changing review settings automatically from the measures.
- Learning across repositories.
- Measuring reviews of pull requests Feanor didn't open.
- Alerts when a measure drops.
- Showing eval reports in the console.
- The skipped merge check (GitHub's list of closed pull requests is over the runner's 1 MiB output limit). It needs its own issue.

## Validation
- **Reviews finish (1–3):** tests with a fake `claude` for a budget stop and another failure. **Then a real review completes on a pull request in this repository.** Report its cost and time, and adjust the $10 if needed. Step 2 doesn't start before that.
- **Outcomes (4–9):** unit tests for each source, a bug carried through three rounds, a claimed fix that the next review rejects, a person's outcome against a later automatic one, and an unmerged pull request.
- **Comments (10–14):** `run-stage` tests for a reply to a finding, an unclear reply, a stopped task, a repeated run and a planted secret. For real: reply to a finding on a pull request and see the outcome in D1.
- **Access:** another repository's rows can't be read or written through any new route, and `data/layout.test.ts` passes.
- **Measures (15–18, 20):** tests for `measures.ts` on a fixed set with known answers, including zero totals. Tests for `pull-watch.ts` with GitHub's revert message, `git revert`'s, and an ordinary fix.
- **Console (15, 16, 19, 30):** screenshots of the Reviews page and a task's findings, in light and dark, plus the empty state. A recording of changing an outcome.
- **Eval (21–29):** tests with a fake `claude`: scoring, near misses, the budget running out, a failed case, `--rescore`, and a second `--set` refused. A test that the clone holds no commit after the case's head. For real: one full run on `pipeline`, with its table in the pull request.
- **Proposals (30–34):** tests for one pull request only, an existing rule, reused sources, an open proposal and a change to a third file. For real: **Propose now** on this repository opens a pull request from its own past feedback ("break up monolithic components" is on #108 and #152).
- **Export (35):** tests of the payload with previews on and off, and one outcome shown in Langfuse or a local receiver.
- The checks in `AGENTS.md` pass at each step.

## Delivery
1. **Get reviews to finish.** Behaviors 1–3. Done when a real review has completed.
2. **Store outcomes, comments and merges in the relay.** Migration `0012`, the data modules, `/runner/outcomes`, `/runner/feedback` and the hourly check. It goes before the runner so the relay is deployed first.
3. **Record outcomes and comments from the runner.** Behaviors 4–7 and 9–13, except the console's part and the weekly import.
4. **Show them in the console.** `measures.ts`, the `/api` routes, the Reviews page, and findings on the task page. Behaviors 6, 8 and 14–20.
5. **Add the incident eval.** Behaviors 21–29, with the first cases and one real run.
6. **Propose rules from feedback.** Behaviors 12 and 30–34, with migration `0013`. Done when a proposal from real feedback is open.
7. **Export outcomes over OpenTelemetry.** Behavior 35.
