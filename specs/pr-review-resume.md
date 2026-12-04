# Let a pull request review resume the factory task

## Summary
Submitting a review on a pull request the factory opened is itself the instruction: the task resumes with the review (summary plus every line comment with file, line and diff hunk) as its input. The GitHub App's "Pull request review" webhook goes to the relay's `/github` route. The relay checks trust, maps the pull request to its task, deduplicates by delivery ID and dispatches a new event to the repository's workflow with the tracking issue number. The factory pushes fixes to the same branch and pull request, and its handoff says how it handled each comment. Part of JOP-48 (Refs #62).

## Behavior
1. **Webhook.** The GitHub App subscribes to the Pull request review event. The relay's `/github` route handles `pull_request_review` with action `submitted`, after the existing signature check (bad signature: 401, no side effects). Other actions (`edited`, `dismissed`) and `pull_request_review_comment` are ignored, so one review is one run.
2. **Which reviews count.** The relay dispatches only if all hold:
   - `review.user.type != 'Bot'` and `review.author_association` is OWNER, MEMBER or COLLABORATOR (the comments rule; the factory's own reviews are Bot and ignored).
   - The review state is `commented` or `changes_requested`. An `approved` review counts only if it has a body or line comments; an empty approval does nothing.
   - The pull request is open, and its head repository is the base repository (fork PRs are ignored).
   - The repository has the App installed (`installations` table) and the PR maps to a task (3).
3. **PR → task.**
   - Candidate issue numbers come from the PR description: `Tracking issue: #N`, `Closes|Refs|Fixes #N`. (Implement writes "Closes #N" and spec writes "Refs #N".)
   - A candidate is accepted if either holds: (a) the issue's task state (hidden comment, read with the installation token) references the PR URL (`outputs.*.pr`, `spec_pr`, or any output string equal to it); or (b) a `sessions` row exists for this repo and that issue, and the PR was opened by a bot. The description alone never selects a task, so a stranger's PR saying "Closes #5" cannot aim a review at another task.
   - If no candidate is accepted, scan the task state of the newest 50 open issues for the PR URL. No match: ignore the review.
   - A task whose state is `stopped`, or whose issue is closed, is ignored.
4. **Dedup.** The relay records `X-GitHub-Delivery` in the `events` table before dispatching (as `/linear-agent` does). A repeated delivery returns `ok` and dispatches nothing. If the dispatch fails, the row is removed so GitHub's redelivery can retry, and the relay returns 502.
5. **Dispatch.** The relay sends a `github-review` `repository_dispatch` to the repository with `client_payload: { issue, pr, review, reviewer, state, repo }`: the tracking issue number, PR number, review ID, reviewer login and review state. It carries no review text, so the payload stays small and review content never passes through the relay.
6. **Resuming (runner).** `resolveTask` handles `github-review` like `linear-agent`: `mention: true`, no `@factory` needed.
   - Task waiting: the review is a reply to the waiting stage.
   - Task finished: a follow-up task with `earlier_task`, keeping its Linear link.
   - Task open but not waiting (last run died): treated as a reply, as comments are today.
7. **Input format.** The runner reads the review with `gh api repos/{owner}/{repo}/pulls/{n}/reviews/{id}` and `.../comments` (paginated) and builds one `reply` string, marked untrusted data: `@reviewer (review on <PR url>, <state>)`, the PR number and head branch, the review body, then each line comment as path, line, diff hunk and body. Capped at 60,000 characters in total (assumption).
8. **Concurrency.** The dispatch carries `issue`, so the existing group `factory-<issue>` applies: a review never runs beside the task's own run, and a review arriving mid-run waits for it. No workflow job or `if:` change beyond listing the event type.
9. **Implement stage.** When the input is a review, address each comment on the same branch and pull request (push, don't open a new PR), and list in the handoff what changed for each comment, or why nothing did.
10. **Output.** The handoff goes where the task's goes today: Linear for a Linear task. The factory never comments on GitHub.
11. **No-ops.** Unmapped PR, untrusted or bot reviewer, empty approval, fork or closed PR, stopped task, duplicate delivery: the relay returns `ignored` or `ok` and dispatches nothing. No workflow run starts.

## Technical design
- `.factory/relay/src/github-app.js`
  - `handleGithub`: add a `pull_request_review` branch before the existing `installation` ones (this event has `installation.id`, so the `ignored` early return is unaffected). It calls a new `handleReview(env, p, delivery)`.
  - New exported helpers, each unit-testable with injected `fetch`/DB: `trustedReview(p)` (rule 2, no I/O), `prCandidates(body)` (rule 3 regexes), `taskForPullRequest(env, repo, pr)` (confirm candidates, then scan; reuses `readState` from `.factory/runner/state.mjs`, which is side-effect free and already shared with the API), and `reviewHasComments(env, repo, pr, id)` (one call, only for an empty-body approval).
  - GitHub calls use `githubAuth(env, repo)` from `config.js`; dispatch uses `sendDispatch` from `dispatch.js`.
  - Dedup via the `events` table, same helper shape as `firstDelivery` in `linear-agent.js` (move it to a shared module rather than copy it).
- `.github/workflows/factory.yml`: add `github-review` to the `repository_dispatch` types. Nothing else: `run.if` already admits any non-`console-stop` dispatch, and the concurrency group and `run-name` already read `client_payload.issue`.
- `.factory/runner/run-stage.mjs`: `resolveTask` gains a `github-review` branch (rules 6, 7); `main` ignores a review on a stopped task. A small `reviewInput(repo, pr, id, gh)` function builds the text.
- `.factory/stages/implement.md`: add the review-input rule (9).
- No migration: `events` and `sessions` exist.
- `README.md` setup (step 2, GitHub App): add "Pull request review" to the subscribed events next to Installation and Installation repositories, and note it needs the Pull requests permission (already listed). Add one line under "How it works" that a review on a factory pull request resumes the task. Update the `/github` route comments in `index.js` and `specs/feanor-app.md`'s route list.
- Existing installations must tick the new event in the App settings (and accept the permission prompt if one appears); until then reviews do nothing. Mention this in the README.

## Decisions
- **Relay webhook vs workflow trigger.** Relay, as the requester directed. It reuses the signed `/github` route, the `events` dedup table and the installation token, and the dispatch carries the issue number, so no resolve job or concurrency change is needed. Cost: the App must subscribe to one more event.
- **PR → task: description, state, or both.** Description candidates confirmed by sessions or task state, then a bounded scan. The description is one cheap read but is editable and spoofable; state alone costs a call per open task.
- **Dedup location.** Delivery ID in `events`, as the requester directed, instead of review IDs in task state. It needs no state write and no change to follow-up states.
- **Review text location.** The runner reads it, not the relay, so the relay stays free of review content and the payload is small.
- **Review vs line comment events.** `pull_request_review` only, so one review is one run.

## Assumptions
- A finished task's review starts the blueprint from its start stage (triage), like an `@factory` follow-up.
- Reviews on a PR whose task is stopped or whose issue is closed are ignored.
- GitHub keeps one pending run per concurrency group, so if several reviews queue behind one running task, only the newest pending run survives. Same limit as comments today.
- A spec PR counts: a review on it is a reply to the waiting spec stage.
- An `approved` review with a body or line comments counts.
- Rule 3(b) (session row plus bot-opened PR) is an extra fast path; if it feels too loose, drop it and rely on task state alone.
- A manual redelivery from GitHub's UI reuses the delivery ID, so it is deduped; a user who wants to rerun resubmits a review.

## Out of scope
- Reviewing inside the console (follow-up issue).
- The workflow's own `pull_request_review` trigger.
- Replying on GitHub, resolving review threads, reacting to `dismissed` reviews.
- Merging.

## Validation
- Relay unit tests (`node --test .factory/relay/src/*.test.js`):
  - PR→task: found via description + state; found via sessions + bot PR; description names a task whose state doesn't reference the PR (rejected); found via the open-issue scan; no match.
  - Trust: Bot, NONE/CONTRIBUTOR/FIRST_TIME association, fork head, closed PR, `dismissed`/`edited` action, empty approval (no line comments) are all ignored; commented, changes_requested, approved-with-body and approved-with-line-comments dispatch.
  - Dedup: the same delivery ID twice dispatches once; a failed dispatch removes the row.
  - Bad signature: 401, nothing dispatched. The dispatch payload has the tracking issue, PR, review ID.
- Runner unit tests (`node --test .factory/runner/*.test.mjs`): `github-review` gives reply (waiting), follow-up with `earlier` (finished), reply (died); stopped task is a no-op; review text includes path, line, hunk and body, and line comments paginate.
- Workflow test: `factory.yml` lists `github-review`; the concurrency group still keys on `client_payload.issue`.
- Manual (after the App event is enabled): submit a Request-changes review on a factory PR; one run starts, pushes to the same branch, and the Linear handoff lists each comment. Submit a bare approval: no run.

## Delivery
One pull request: the relay handler, runner branch, workflow type, implement-stage rule and docs are small and only useful together.
