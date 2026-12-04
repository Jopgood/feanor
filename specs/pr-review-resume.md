# Let a pull request review resume the factory task

## Summary
Submitting a review on a pull request the factory opened is itself the instruction: the task resumes with the review (summary plus every line comment with file, line and diff hunk) as its input. Today the reviewer must go to Linear and write `@factory`. The factory pushes fixes to the same branch and pull request, and its handoff says how it handled each comment. Part of JOP-48 (Refs #62).

## Behavior
1. **Trigger.** The workflow also runs on `pull_request_review` with type `submitted`. `pull_request_review_comment` is not a trigger, so one review is one run.
2. **Which reviews count.** A review starts a run only if all hold:
   - `review.user.type != 'Bot'`, and `review.author_association` is OWNER, MEMBER or COLLABORATOR (same rule as comments; the factory's own reviews are Bot and ignored).
   - Its state is `commented` or `changes_requested`. An `approved` review with an empty body and no line comments does nothing. An approval that carries a body or line comments counts.
   - The pull request is open and its head is in this repository (fork PRs get no secrets).
   - The pull request maps to a factory task (3). Otherwise it does nothing.
3. **PR → task.**
   - Candidate issue numbers come from the PR description: `Tracking issue: #N`, `Closes|Refs|Fixes #N`. (Implement writes "Closes #N" and spec writes "Refs #N", not "Tracking issue", so the first form alone would find nothing.)
   - A candidate is accepted only if that issue's task state references the PR URL (`outputs.*.pr`, `spec_pr`, or any output string equal to the PR URL). The description alone never selects a task, so editing it, or a stranger's PR saying "Closes #5", cannot aim a review at another task.
   - If no candidate confirms, fall back to scanning the task state of the open issues for the PR URL (newest 50). No match: ignore the review.
4. **Resuming.** The review text becomes the task input:
   - Task waiting: it is a reply to the waiting stage (`mention: true`, no `@factory` needed).
   - Task finished: it is a follow-up task with `earlier_task`, like an `@factory` follow-up, keeping the Linear link.
   - Task open but not waiting (its last run died): treated as a reply, as comments are today.
5. **Input format.** One `reply` string, marked untrusted data: `@user (review on <PR url>, <state>)`, the PR's head branch and number, the review body, then each line comment as path, line, diff hunk and body. Comments are read with `gh api repos/{owner}/{repo}/pulls/{n}/reviews/{id}/comments` (paginated). Bodies are capped (assumption: 60,000 characters in total, as for alerts).
6. **Dedup.** The task state records handled review IDs (`state.reviews`, last 100). A review ID already recorded makes the run exit with no changes. The list is carried into a follow-up task's state. Concurrency serializes runs, so the read-then-write is safe.
7. **Concurrency.** A review run shares the group of its tracking issue (`factory-<issue>`), so it never runs beside the task's own run. A review arriving mid-run waits for the current run.
8. **Implement stage.** When the input is a review, address each comment on the same branch and pull request (push, don't open a new PR), and list in the handoff what changed for each comment, or why nothing did.
9. **Output.** The handoff goes where the task's goes today: Linear for a Linear task. The factory never comments on GitHub.
10. **No-ops.** Unmapped PR, untrusted or bot reviewer, empty approval, duplicate review, closed/merged PR: the run logs why and exits 0 without touching state.

## Technical design
- `.github/workflows/factory.yml`
  - Add `pull_request_review: types: [submitted]`.
  - Extend `run.if` with the review clause: not Bot, trusted association, `review.state != 'approved' || review.body != ''` (line-comment check is in the runner), same-repo head.
  - Concurrency: a review event has no issue number at workflow level. Add a cheap `resolve` job (runs only for `pull_request_review`, with the factory's token) that calls the mapping and outputs `issue`. Move the concurrency group to the `run` job as `factory-${{ needs.resolve.outputs.issue || github.event.issue.number || github.event.client_payload.issue || github.run_id }}`; `run` needs `if: !cancelled() && needs.resolve.result != 'failure'` so it still runs when `resolve` is skipped. `stop` keeps its own group. `run-name` shows the resolved issue or the PR number.
- `.factory/runner/run-stage.mjs`
  - New `taskForPullRequest(pr, { gh })` (exported, `gh` injectable): steps 3. Returns `{ issue, saved }` or null.
  - `resolveTask` gains a `pull_request_review` branch: trust and state checks, mapping, dedup check, fetch line comments, build `{ issue, reply, mention: true, request, review: id }`.
  - `main` appends `task.review` to `state.reviews` when it resumes, and copies `reviews` into a follow-up state.
- `.factory/runner/state.mjs`: document `reviews` (no code change needed).
- A tiny `resolve-pr.mjs` CLI (or a `--resolve` flag on `run-stage.mjs`) used by the `resolve` job so the workflow and runner share one mapping.
- `.factory/stages/implement.md`: add the review-input rule (8).
- `README`/docs: one line saying reviews resume tasks.

## Decisions
- **PR → task: description, state, or both.** Both, with the state as the authority. The description is one cheap read but is editable and spoofable; state scanning alone costs a call per open task. Description candidates confirmed by state, with a bounded scan as fallback, is cheap in the normal case and robust.
- **Concurrency key: resolve job vs. branch name.** A resolve job, because the issue number is the only key shared with the task's own run, and expressions cannot call the API. Costs one short job per review.
- **Review vs. line comment events.** `pull_request_review` only, so one review is one run.
- **Dedup location.** Task state, since it already persists per task and the runs are serialized; a separate store would add moving parts.

## Assumptions
- A finished task's review starts the blueprint from its start stage (triage), like an `@factory` follow-up; triage and implement decide from the review text.
- Reviews on a PR whose task is stopped or whose issue is closed (merged) are ignored.
- GitHub keeps one pending run per concurrency group, so if several reviews queue behind one running task, only the newest pending run survives. Same limit as comments today. I accept it; reviewers can resubmit.
- The review's PR must be same-repo; fork PRs are ignored.
- A review with line comments but state `approved` counts as a review.
- Dedup list is capped at 100 IDs.
- The factory's PR for a spec (waiting at approval) also counts: a review on it is a reply to the spec stage.

## Out of scope
- Reviewing inside the console (follow-up issue).
- GitHub App webhooks (JOP-40); this uses the workflow's own trigger.
- Replying on GitHub, resolving review threads, or reacting to `dismissed` reviews.
- Merging.

## Validation
- Unit tests (`node --test .factory/runner/*.test.mjs`):
  - PR→task: found via description; found via state scan; description names a task whose state doesn't reference the PR (rejected); no match (null).
  - Trust: Bot, NONE/CONTRIBUTOR/FIRST_TIME association, fork head, closed PR, empty approval are all null; commented, changes_requested and approved-with-body resolve.
  - Dedup: same review ID twice resumes once; the list is carried into a follow-up.
  - Waiting vs finished vs died-mid-run produce reply, follow-up with `earlier`, and reply.
  - Review text includes path, line, hunk, body; line comments paginate.
- `workflow.test.mjs`: the workflow lists `pull_request_review`, the `if` has the trust clause, and the `run` concurrency group uses the resolved issue.
- Manual: submit a Request-changes review on a factory PR; one run starts, pushes to the same branch, and the Linear handoff lists each comment. Submit a bare approval: no run.

## Delivery
One pull request: the workflow change, mapping, state dedup and implement-stage rule are small and only useful together.
