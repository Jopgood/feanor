# Console-first Feanor

> **Partly replaced.** Delivery steps 2 to 4 (connectors, console intake and the GitHub Issues connector) are replaced by [`integrations.md`](integrations.md), which also keeps the GitHub tracking issue for every task. Where the two disagree, `integrations.md` wins. Steps 1 (tasks in D1), 5 (settings in D1) and 6 (`v2`) still stand. Step 1 now runs inside the integrations delivery, after its step 1 and before its step 2.

## Summary
Make the console Feanor's home: where tasks are started, followed, approved and tuned. Task state, the conversation and tuned settings move out of the GitHub tracking issue and repository files and into the relay's D1. Linear and GitHub Issues become optional connectors. When one is connected, the tracker holds the issue (what to do), and Feanor mirrors activity, status and pull request links to it. Devin, Factory, Codex and Codegen all work this way (see Decisions). Feanor stays distinct from Linear's own agents because it runs on the user's GitHub Actions and keys, follows the repository's own rules, and keeps its data in the user's relay.

## Behavior

### Tasks
1. A task is a row in D1 with:
   - its repository, title and request
   - a status: queued, running, waiting, done, failed or stopped
   - its current stage, its outputs, its conversation and its runs
   - the settings version it runs with
   - optionally, one linked issue: the connector, the issue's ID and its URL
2. The console's **New task** form takes a repository, a title, a request and, optionally, an issue to link. Saving it starts the task.
3. The task page shows:
   - the conversation, stage progress, steps, cost and the pull request
   - a reply box that resumes a waiting task
   - approve and reject at gates, and stop
4. Without a connector, tasks are native. A native task has a title, a description and a status, and nothing else: no labels, assignees, cycles or projects. The console is not an issue tracker.
5. An issue links to at most one open task. A follow-up on the same issue starts a new task that gets the finished one as `earlier_task`, as today.

### Connectors
6. A connector turns outside events into two calls: start a task with a linked issue, and add a message to a task. In the other direction it mirrors activity, messages, status and pull request links to the issue.
7. **Linear connector.** It keeps today's behavior:
   - Assigning or mentioning Feanor starts a task, a reply resumes it, and Linear's stop stops it.
   - Feanor posts agent activity and the plan, moves the issue to a started state, and closes the task when the issue is Done or Canceled.
   - The issue is read fresh on every run, as `/runner/issue` does now. Feanor never edits the issue's title or description.
8. **GitHub Issues connector.** On a repository that is set up for Feanor:
   - Mentioning `@<app slug>` on an issue, or adding the `feanor` label, starts a task.
   - A comment that mentions the App resumes a waiting task.
   - Feanor comments its messages as the App, and closing the issue stops the task.
9. The tracking issue goes away. A task no longer creates a GitHub issue to hold its state. A repository that wants its tasks to be GitHub issues uses the GitHub connector.
10. A task that is still running on a state comment resumes once more from that comment. The runner then writes its state to D1 and never reads the comment again.

### Settings
11. Settings that are tuned rather than reviewed move to the relay:
    - Moving: the blueprint, stage prompts, workers, presets, models, effort, budgets, and general skills such as merge-risk.
    - Staying in the repository: `AGENTS.md`, checks, repository rules (JOP-106), and skills that describe the codebase.
12. Settings resolve in this order, later layers winning:
    1. Feanor's defaults, from the release.
    2. Account settings: the GitHub account or organization that installed the App.
    3. Repository settings, in D1.
    4. The repository's own files, for code-bound rules.

    A repository's `.factory/` overrides of stages, workers or the blueprint keep working until `v2`. The console shows a notice on those repositories that offers to move the overrides into settings.
13. Every settings change saves a new version, with who made it, when, and the diff. The console shows the history and can restore an earlier version. Each run records the version it used, and its steps link to it.

### Runner
14. The runner reads and writes task state only through the relay, at `GET` and `PUT /runner/task`. It never touches issue comments.
15. Messages go to `/runner/message`. The relay stores them on the task, then sends them to the linked connector, if any.
16. The runner gets its settings from `/runner/settings`. `resolveSettings` merges them with the repository's files in the order above.

## Technical design
- **D1 migration:**
  - New tables: `tasks`, `task_messages`, `settings_versions` (scope, key, body, author, created_at) and `settings_current` (scope, key, version_id).
  - `steps` and `budgets` gain a `task_id` column, backfilled from the existing repo and issue keys.
  - `sessions` becomes the Linear connector's map from a Linear issue to a task.
- **Relay:**
  - `src/tasks.ts`: create tasks, read and update them, and track their status.
  - `src/connectors/types.ts` defines the `Connector` interface (`start`, `message`, `mirror`).
  - `src/connectors/linear.ts` takes over from `linear-agent.ts`.
  - `src/connectors/github.ts` handles the `issues` and `issue_comment` webhooks on `/github`.
  - New `/api` routes: `POST /api/tasks`, `POST /api/tasks/:id/messages`, `POST /api/tasks/:id/gate`, and the settings routes (`GET`, `PUT`, history, restore).
  - New `/runner` routes: `/runner/task` and `/runner/settings`.
- **Dispatch:** the `repository_dispatch` payload carries the task ID instead of an issue number. The reusable workflow's `run-name` and concurrency group use the task ID.
- **Runner:**
  - `state.ts` reads and writes through the relay. The state comment code stays only to read old tasks once.
  - `run-stage.ts` drops its tracking-issue comment calls.
  - `settings.ts` adds the relay layer.
- **Console:**
  - A New task form.
  - Task page actions for native tasks.
  - A Settings view per account and repository, with history and restore.
  - A notice on repositories that still have `.factory/` overrides.
- **Caller template (`v2`):** drop the `issues` and `issue_comment` triggers. GitHub events reach Feanor through the App's webhook, and the runner only receives dispatches. `migrate.ts` gains a step that moves a repository's stage, worker and blueprint overrides into relay settings.

## Decisions
- **Where issues live:** in the tracker when one is connected, and in Feanor's own task record otherwise. Issue content is never synced both ways.
  - This matches every product we read:
    - Devin and Codex start a session or chat from a Linear assignment or mention, and link back to it.
    - Factory's Linear delegation runs a session and posts activity and pull request links. Its workstreams also have their own Tasks list.
    - Codegen writes statuses and sub-issues back to Linear.
  - None of them sync issue content both ways, which avoids conflicts.
- **Native tasks stay minimal.** A full issue tracker would compete with Linear head-on, which is the fight Linear wins.
- **Tuned settings live in D1 with versions, not in git.** They change because Feanor is being tuned, not because the code changed, and today each tweak costs a pull request in every repository. Versions in D1 replace what git gave: history, diffs, restore, and a record of which version a run used.
- **GitHub issues reach Feanor through the relay** (the App webhook), not through the caller workflow's `issues` trigger. Every connector then takes the same path, and runs start only from dispatches.
- **The tracking issue is dropped, not kept as a mirror.** Repositories that want GitHub issues get them from the GitHub connector, with no second record of the task.

## Assumptions
- Task IDs are random text IDs, shown shortened in the console.
- The top settings scope is the GitHub account or organization that installed the App. Feanor has no workspace of its own yet.
- A console user sees a repository's tasks and settings when GitHub gives them access to that repository, as with console sign-in today.
- The GitHub connector's trigger is a mention or the `feanor` label, because a GitHub App can't be assigned an issue.
- Tasks that are in flight migrate the next time they run. There is no bulk migration.
- Repository `.factory/` overrides of stages, workers and the blueprint keep working until `v2`.

## Out of scope
- Jira, Slack and other connectors. The interface allows them later.
- Labels, assignees, cycles and projects on native tasks.
- Two-way sync of issue content.
- Roles and permissions beyond GitHub repository access.
- Sharing blueprints and prompts between accounts. The versioned settings store is the base for it, later.
- Moving `AGENTS.md`, checks or repository rules out of repositories.

## Validation
- **Relay tests:**
  - Creating tasks and changing their status.
  - Each connector's mapping from events to tasks and from task updates to issues, including stop and close.
  - Settings resolution across the four layers, saving versions, restoring a version, and a run recording its version.
  - `/runner/task` and `/runner/settings` reject a token from any other workflow, as the other `/runner` routes do.
- **Runner tests:**
  - State reads and writes go through a fake relay.
  - An old state comment is read once, and later runs ignore it.
- **Console tests:** the New task form, reply, the gate actions, and the Settings history.
- **Manual, end to end:**
  - A console-only task on a test repository.
  - A Linear task on marky.
  - A GitHub-issue task on feanor.
  - Resuming a task that was waiting on a state comment from before the change.

## Delivery
1. **Tasks in D1.** Add the `tasks` and `task_messages` tables, `/runner/task`, and `task_id` on `steps` and `budgets`. The runner reads and writes state through the relay, and old state comments are migrated when read. The tracking issue is still created. Ships the same behavior, with state stored in D1.
2. **Connectors.** Add the `Connector` interface, and move the Linear code behind it. Linear tasks stop creating a tracking issue, and messages reach Linear through the connector. Ships Linear tasks with no GitHub tracking issue.
3. **Console intake.** Add the New task form, and reply, gates and stop for native tasks. Ships tasks that start and run entirely from the console.
4. **GitHub Issues connector.** Mentions and the `feanor` label on issues start tasks through the App webhook, and no task creates a tracking issue any more. Ships GitHub issues as an optional tracker.
5. **Settings in D1.** Add settings versions and `/runner/settings`, and the console's Settings view with history and restore. Runs record their version. Ships tuned settings outside repositories.
6. **`v2`.** The caller template drops the issue triggers, `migrate.ts` moves `.factory/` overrides into settings, and the release notes say what callers must change. Ships the cleanup and a new major tag.
