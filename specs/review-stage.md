# A review stage: finders, verifiers and a round cap

Part of JOP-141. The requester accepted every recommendation in the interview (December 2026).

## Summary
Feanor's pull requests get no review before the requester's. This adds a `review` stage that runs after `implement`. Finder subagents look for problems, one per lens, and verifier subagents vote on each one. The runner counts the votes, sends confirmed bugs back to be fixed at most twice, then posts one GitHub review and marks the pull request ready. `pipeline` has it on; `bare` turns it on with one line.

## Behavior

### When a review runs
1. In `pipeline`, `implement` routes to `review`, and `review` to `handoff`. The requester hears nothing until review ends, unless a stage has to wait for them.
2. The runner tells any stage that routes to a review to leave the pull request a draft, and to output `ready: true` when the work is complete and its checks pass.
3. Review is skipped, without running `claude`, when:
   - there is no pull request;
   - it is closed, or in another repository;
   - `ready` isn't `true`.

   The task goes on to `handoff`, the message says why, and a draft stays a draft. When several pull requests are output, the first open one in this repository is reviewed, and the message names the others as not reviewed.
4. `bare` includes the stage but doesn't route to it, so it behaves as today. `stages: { bare: { to: review } }` turns it on; bugs then go back to `bare`, and review ends the task. The final message holds `bare`'s last report, then the review result.

### What a round covers
5. **First review of a pull request:** the full diff, from its merge base with the base branch.
6. **Later reviews:** only the changes since the last reviewed commit, in files the pull request still changes. Commits merged in from the base branch therefore add no unrelated files.
7. **Full diff again** when the last reviewed commit isn't an ancestor of the head (a force-push or rebase), or when it can't be read.
8. **Bugs sent for fixing** in this task are checked again in the next round, whatever the diff. A bug stays open while a quorum still finds it real; otherwise it is closed.
9. **No new commits after a fix round:** no review runs. The rounds end with the open bugs and implement's reasons.
10. **After the requester's own review:** the follow-up task reviews only the new commits, with a fresh round count. Bugs left open by the earlier task aren't carried over, because the requester has already seen them.

### Finding and voting
11. There is one finder per lens. Each reads its part of the diff and the code around it:
    - `regressions`: breaks an existing feature;
    - `security`: opens a security hole;
    - `intent`: doesn't do what the approved spec asked, or the issue when there is no spec;
    - `rules`: breaks `AGENTS.md` or `REVIEW.md`.
12. Finders report what would break production, and nits only when `nits` is on. Duplicates are merged. A review takes at most 30 new findings, most severe first, and says how many it dropped.
13. Three verifiers each judge every finding on their own: is it real, is it a `bug`, `nit` or `pre_existing`, how severe is it, and why. They don't see each other's votes. With no findings, no verifiers run.
14. **The runner counts the votes:**
    - Kept: at least `quorum` verifiers say it is real. Anything else is rejected.
    - A kept finding is a `bug` or `pre_existing` only when at least `quorum` give that verdict. Otherwise it is a `nit`.
    - Severity (`high`, `medium`, `low`) is the most common among the votes for that verdict. A tie takes the lower.
15. The run counts as failed when `claude` fails, a lens has no report, a file doesn't parse, or fewer than `quorum` verifiers voted on every finding.

### Rounds
16. Bugs go back in one batch while fix rounds are left (`max_rounds`, default 2). The fixing stage is told to fix them together, look for more of the same kind across the pull request, change nothing else, and say for each bug what changed or why nothing did.
17. After the last fix round, one final review covers that fix. It can only comment. The default is therefore at most 3 reviews and 2 fixes.
18. The runner chooses the route and ignores `next` from the review run, so no prompt can add a round.
19. Nits and pre-existing problems never go back.
20. With `fix: false`, there is one review and every bug becomes a comment.

### Ending
21. When the rounds end, the runner posts one GitHub review (see [PR comment format](#pr-comment-format)), then marks the pull request ready, even with bugs open. One that was already ready stays ready.
22. `handoff` gets the result and gives the requester the number of open bugs and a link to the review.
23. **A failed review** is retried once in the same step. If it fails again, open bugs from earlier rounds are posted, the summary starts with "Not fully reviewed" and the reason, and the pull request is marked ready and handed over. The last reviewed commit doesn't move.
24. If posting the review or marking it ready fails, the job logs a warning and the message says so and lists the open bugs. The task still ends.
25. A found merge and the task budget still stop a review, as they do any stage.

### Limits on the review run
26. The review never pushes. It gets no GitHub token or OIDC variables, and the hook blocks `git push` and `gh` during it.
27. `REVIEW.md` and `AGENTS.md` come from the default branch, so a pull request can't loosen its own review. A missing `REVIEW.md` is fine. The stage prompt and lenses are read when the job starts, before any stage changes the checkout.
28. Known secrets are redacted from findings before they reach D1, GitHub or Linear.

## Technical design

### Blueprint settings
`Stage` (`runner/schemas/blueprint.ts`) gains `budget_usd`, a limit per run for any stage, and `review`, which marks a review stage:

```yaml
  review:
    worker: reviewer
    model: opus
    budget_usd: 3
    review:
      lenses: [regressions, security, intent, rules]
      verifiers: 3
      quorum: 2
      max_rounds: 2      # 0 to 5
      fix: implement     # or false: bugs only become comments
      nits: true
    prompt:
      file: stages/review.md
    to:
      - stage: implement
        when: Bugs were confirmed and fix rounds are left.
      - stage: handoff
        when: Otherwise.
```

- `effort` works as on any stage. `--max-budget-usd` is the smaller of `budget_usd` and what's left of the task's budget.
- `mergeBlueprint` merges `review` key by key, so a repository can set only `max_rounds`.
- The run fails at the start, naming the setting, when `quorum` is above `verifiers`, a lens has no file, or `fix` isn't in `to`. Besides `fix`, `to` must hold exactly one route.
- In `bare`, `fix` is `bare` and the other route is `end`.
- `to` stays a normal route list, so the console's blueprint view needs no change.

### Runner
- **`review.ts` (new), pure:** diff choice, vote counting, round counting, the route, and the review's text.
- **`review-run.ts` (new), I/O:** git, `gh`, relay calls, the working folder and the retry. `main` calls it for a stage with `review`, instead of `buildPrompt` and `decideStep`. Budget gate, merge check, step record, activity rows and trace stay shared. Each attempt has its own step record and trace.
- **Working folder,** under `RUNNER_TEMP`:

  | Path | Holds | Written by |
  |---|---|---|
  | `work/` | empty; `claude`'s working directory, so the pull request's own instructions and settings don't load at launch | runner |
  | `head/` | a detached `git worktree` of the head commit | runner |
  | `input/` | the diff, request, current Linear issue, pull request description, default-branch rules, open bugs, implement's answers | runner |
  | `finders/<lens>.json` | one finder's report | finder |
  | `findings.json` | merged findings with IDs, including the open bugs at their current lines | main session |
  | `votes/<n>.json` | one verifier's votes | verifier |

  The `intent` lens uses the spec file named in the request or on the pull request's branch, else the issue.
- **Subagents:** the runner writes finder and verifier definitions to a file and passes it with `--agents`. Their tools are `Read`, `Grep`, `Glob`, `Bash` and `Write`. They use the stage's model.
- **Waiting for them:** set `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` to 30 minutes for this run. By default `claude -p` drops background subagents 10 minutes after the last turn ([docs](https://code.claude.com/docs/en/headless.md)).
- **No pushing:** drop `GH_TOKEN`, `GITHUB_TOKEN` and `ACTIONS_ID_TOKEN_*` from the environment, and point `GIT_CONFIG_GLOBAL` at an empty file so git has no credential helper. The hook blocks the rest when `FEANOR_REVIEW=1`.
- **Round count:** the higher of two counts, so a failed write never allows an extra round:
  - this task's rows in D1 with outcome `fix`, matched by the run URLs in `state.runs`, as `taskSpend` does;
  - the times `state.runs` goes from the review stage to the `fix` stage.
- **`MAX_STAGES_PER_RUN`** (8) no longer counts review runs. The round cap already limits them.
- **`outputs.review`:** `pr`, `head`, `rounds`, `status` (`clean`, `open_bugs`, `incomplete`, `skipped`), counts, `url`, and the open bugs, which the fixing stage needs. Everything else is in D1.
- **`buildPrompt`** gains two sections: behavior 2 for a stage that routes to a review, and behavior 16 for a stage with bugs to fix, which adds a `fixes` output. They come from the runner, so they work in `bare` and in repositories with their own prompts.

### Definition files
- New: `stages/review.md`, `lenses/{regressions,security,intent,rules}.md`, `workers/reviewer/worker.md`. All resolve through the two roots, so a repository can replace a lens or add one.
- `stages/implement.md`: mark the pull request ready only when no review follows. `merge-risk` stays.
- `stages/handoff.md`: report the review result.
- `REVIEW.md` at this repository's root: short, pointing at the rules in `AGENTS.md` that checks can't catch (state in D1, access on every data function, no secrets in logs) and what to ignore (generated files, lockfiles).
- `README.md` (presets, gates, `REVIEW.md`) and `AGENTS.md` (new files and the `reviews` data module).

### Relay
Migration `0008_reviews.sql`. As in `traces`, `repo` is lowercase and comes from the OIDC token.

- **`reviews`,** one row per review that ran to the end or failed twice: `id` (UUID from the runner), `repo`, `issue`, `pr`, `run_url`, `round`, `base_sha`, `head_sha`, `full_diff`, `outcome` (`fix`, `done`, `failed`), `created_at`. Indexes on `(repo, pr, created_at)` and `(repo, issue)`.
- **`findings`,** one row per finding per review: `review_id`, `seq`, `lens`, `verdict`, `severity`, `file`, `line`, `title`, `detail`, `agreed` (0 or 1), `votes_real`, `votes` (JSON), `carried_from` (the earlier review's ID and `seq`, for a bug checked again). Primary key `(review_id, seq)`. A rejected finding keeps its finder's verdict and severity, with `agreed` 0.

Routes, for the token's repository only:
- **`POST /runner/reviews`** stores a review and its findings in one batch. A repeated ID gets `409`; an uninstalled repository gets `403`.
- **`GET /runner/reviews?pr=<n>&issue=<n>`** returns the pull request's last reviewed commit (from its newest row that isn't `failed`) and the issue's reviews with their findings.

The SQL is in `data/reviews.ts`, taking an `Access`. `findings` has no `repo`, so it is reached only through its review. The shared schema is `runner/schemas/review.ts`.

### Without a relay, or when it fails
- Reading fails: the review covers the full diff, and rounds are counted from `state.runs`.
- Writing fails: a warning. The next review covers more, never less.
- Nits and pre-existing problems from earlier rounds are kept in the job's memory. A task resumed in a new job loses them; open bugs are kept.

### PR comment format
One review with event `COMMENT`, on the last reviewed commit. The relay ignores bot reviews, so it can't start a task.

**Line comment,** one per open bug:

```
**Bug · high · regressions:** <title>

<what breaks, and when>

Verifiers: 3 of 3 agreed. <implement's reason, if it made no change>
```

**Summary:**

```
## Feanor review
<No open bugs | N open bugs | Not fully reviewed: reason>
Reviewed up to <sha>, in N rounds. N bugs found and fixed.

### Bugs outside the diff
### Nits
### Pre-existing problems
```

- Empty sections are left out. List items are `file:line`, then one sentence. Each list shows at most 20 items and counts the rest.
- GitHub refuses line comments outside the diff, so those bugs go in the summary.
- A clean review is still posted, so the requester can see it ran.
- A hidden marker with the task and commit stops a resumed job posting it twice.

## Decisions
1. **Our own finders and verifiers,** over wrapping `/code-review`. The skill is available to the runner, takes a commit range and reads `REVIEW.md`, but its docs show no lens or quorum setting and no spec check, and we couldn't store votes.
2. **2 of 3 verifiers, each judging every finding,** over separate verifiers per finding. A review uses about 7 subagents, however many findings there are.
3. **The runner counts votes from files the verifiers write,** over votes relayed in the final reply. The main session never retypes a vote.
4. **2 fix rounds and a final comment-only review,** over 2 reviews with 1 fix. Nothing reaches the requester unreviewed, at the cost of a third review.
5. **Draft until review ends,** over implement marking it ready. GitHub can notify reviewers as soon as it is ready.
6. **One review at the end,** over comments each round. The requester sees only what is still open.
7. **`opus`, $3 per review run.** The $3 is a starting guess, to tune from the step records. The worst case is $9 for three reviews, or $18 if each is retried.
8. **Retry a failed review once, then hand over,** over stopping to wait.
9. **Review the fixes from the requester's own review too:** new commits only, fresh count.
10. **`merge-risk` stays in implement.** It describes the risk of merging, not bugs.

## Assumptions
The first five were listed in the interview and accepted with the recommendations. The rest are new.

- Review is its own stage, and `bare` ships it unrouted.
- Rules are read from the default branch.
- Review never pushes.
- Rounds, commits and all findings, rejected ones included, are in D1.
- This repository gets a short `REVIEW.md`.
- Unfinished work (`ready` not `true`) isn't reviewed.
- With review on, `bare`'s pull request is marked ready at the end. Today it stays a draft.
- Reviewers read code; they don't run the test suite. Implement and CI do that.
- Review rows are kept, like `steps`, not deleted after 30 days like traces.
- The caps of 30 findings per review and 20 items per list are starting points.

## Out of scope
- Showing findings in the console.
- Reviewing spec pull requests, or pull requests Feanor didn't open.
- Learning from the requester's reactions to findings.
- Per-lens models or budgets.

## Validation
- **Votes, routes and rounds (12, 14–20):** unit tests for `review.ts`, including split votes, ties, the cap with each count higher, and a run that asks for another round.
- **Diff choice (5–9):** tests on a temporary git repository: first review, new commits, a merge from the base branch, a rebase, no new commits.
- **Whole loop (1–4, 10, 21–25):** `run-stage` tests with a fake `claude`, `gh` and relay: clean; fixed in one round; open at the cap; failed once and twice; skipped; no relay; relay errors; resumed mid-loop; follow-up task; `bare` on and off.
- **Limits (26–28):** hook tests; a test that the run's environment has no token; a pull request that edits `REVIEW.md`, `AGENTS.md` and a lens is reviewed with the originals; a planted secret reaches no output.
- **Posting:** a test that bugs off the diff go in the summary, and that a second post is skipped.
- **Relay:** another repository's reviews can't be read or written, a repeated ID gets `409`, and `data/layout.test.ts` passes.
- **`bare` unchanged:** its prompt and `claude` arguments are the same as before when review is off.
- **For real:** after step 2 merges, one task on this repository. Its pull request has the review, its rows are in D1, and the trace shows every finder and verifier finishing. Report its cost and time.
- The checks in `AGENTS.md` pass at each step.

## Delivery
1. **Store reviews in the relay.** The migration, the shared schema, `data/reviews.ts`, the two `/runner/reviews` routes and their tests. Nothing calls them yet. It goes first so the relay is deployed before the runner uses it.
2. **Add the review stage.** The runner modules, blueprint settings, both presets, prompts and lenses, `REVIEW.md` and the docs. Review is on in `pipeline` from this step. Other repositories get it with the next release.
