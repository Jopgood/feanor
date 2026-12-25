# Integrations

Approved by the requester, December 2026. Delivered as four steps, each its own Linear issue (see Delivery). The requester's answers are recorded under Decisions.

## Summary
Feanor is a factory that stands on its own: a repository on GitHub, a blueprint, and the console. An **integration** is a way to connect to the factory, as an **input** (where people ask for work, reply and approve) or as an **output** (where they hear about questions, progress and results), or both. Several integrations can be connected at once. Linear is the recommended integration, but it is no longer part of Feanor's core. Today it is: the relay's main entry point is Linear's agent webhook, Add a project can't finish without Linear, the relay's tables are keyed by Linear workspace, and the runner's task state and prompts name Linear. This spec:

- moves Linear behind one `Integration` interface, extending the one `specs/observability.md` adds;
- makes the console and GitHub Issues integrations under the same interface, so Feanor works with no outside integration at all;
- makes splitting work into steps part of the core, offered whatever the task came from;
- lets each repository connect several integrations, with outputs fanning out.

Slack and Jira come next, each in its own short spec, built on this contract.

## Behavior
1. **Standalone.** A repository added with no integration works: tasks are started, answered, approved, retried and stopped in the console. GitHub issues work too, as today, with the `factory` label or an `@factory` comment.
2. **New task in the console.** The Tasks view has a "New task" button: a title and a description (markdown, with images). It creates the tracking issue and starts the task. The console is the task's origin.
3. **Add a project.** Connecting Linear is an optional step, marked "Recommended". Skipping it finishes the setup. Linear can be connected later from the repository's Integrations page (behavior 7).
4. **Origin.** Every task has one origin: the integration and the item it was asked from (a Linear issue and agent session, a GitHub issue, the console, later a Slack thread or a Jira issue). The factory's questions, approvals and results go to the origin, as they go to Linear today.
5. **Answering from the console.** A question can always be answered in the console as well as in the origin. The answer is posted back to the origin, so the thread there stays complete ("James (in console): …", as today).
6. **Outputs fan out.** A repository can connect integrations as outputs only, for example a chat channel. Each output chooses its events: question asked, pull request ready, task done, task failed, watchdog flag. An output posts a short message with links to the task in the console and in its origin. It never takes replies; replies go to the origin or the console.
7. **Integrations page.** Each repository has an Integrations page in the console. It lists the available integrations (Linear marked "Recommended"), the connected accounts, and for each one what it is connected as (input, output or both), its scope (a Linear team and project, later a Slack channel or a Jira project) and its output events. Connecting, changing and disconnecting happen there. Disconnecting stops new tasks and posts from that integration; tasks it started keep running, and their questions go to the console.
8. **Several at once.** A repository can have any number of connections, including more than one of the same integration (two Linear teams, for example). An incoming request is routed by the connection's scope, as Linear teams and projects are routed today.
9. **Split into steps, always.** When an approved spec has several delivery steps, the breakdown stage runs whatever the origin. The steps become child tasks of the factory task, each with its own tracking issue. Each is mirrored in the origin when the integration can do that: Linear sub-issues (as today), GitHub sub-issues for a GitHub issue, Jira sub-tasks later. The console always shows them under the parent task, with a "Start step" button that is enabled once the step before has merged. Starting a step in its origin (delegating a Linear sub-issue, for example) works too.
10. **No change for Linear users.** A repository that uses Linear today keeps working through the change with no action needed: the same webhook URL, install, team links, agent sessions, sub-issues, attachments and re-reading of the issue. Running tasks finish where they started.

## Technical design

### The contract (`.factory/relay/src/types/integration.ts`)
`specs/observability.md` adds `Integration` with `name`, `describe(row)` and `notify(...)`. This spec gives it the rest:

```ts
interface Integration {
	name: string;                       // "linear", "github", "console", later "slack", "jira"
	displayName: string;
	recommended?: boolean;
	can: { start: boolean; converse: boolean; output: boolean; steps: boolean; attachments: boolean; reread: boolean };
	// Inbound: verify the request, then hand each factory event to `emit`. Absent for the console.
	webhook?(call: { request; env; access; body; ctx }, emit: Emit): Promise<Response>;
	// Connecting an account (OAuth or a token), and listing the scopes a connection can route.
	connect?: { start(request, env): Promise<Response>; callback(request, env): Promise<Response> };
	// A signed-in console user shows which account is theirs (Connect Linear).
	identify?: { start(request, env, session): Promise<Response>; callback(request, env, session, ctx): Promise<Response> };
	scopes?(env, connection): Promise<Scope[]>;
	// Outbound to the origin: a question with options, a progress note, a result, an error, a comment on the item.
	post(call: { env; access; scope }, origin: Origin, message: OutboundMessage): Promise<void>;
	// Outbound to an output-only connection.
	announce?(env, connection, scope: string, event: OutputEvent): Promise<void>;
	// `made` is called after each mirror, so a failure halfway keeps the ones before it.
	mirrorSteps?(call, origin, steps: StepTask[], made?): Promise<StepRef[]>;
	attachment?(call, origin, url: string): Promise<Response>;
	reread?(call, origin): Promise<CurrentRequest>;
	describe(row: IntegrationTask): { label: string; url: string | null } | null;
	notify(env, access, task: IntegrationTask, flag: Flag): Promise<void>;
}
```
- **`emit`, not a list of events.** A webhook answers at once and works in `waitUntil`, since Linear hangs up after about 5 s, so its events aren't known when it answers. `emit` throws when no run started, so the integration can tell the person who asked and let the sender's retry through.
- **`access` and `scope`.** The data layer (`specs/data-access-layer.md`) came after the first draft of this contract: a call carries the request's `Access` and the IDs of its activity rows.
- **`FactoryEvent`** is the one shape every input becomes: `requested`, `replied`, `approved`, `retry`, `stop`, each with the origin, the author's display name, the text and the attachment URLs. The relay turns it into one `repository_dispatch` type, `factory-event`. The caller workflow lists no types, so no repository's workflow changes. `via` names where the text was typed when that isn't the origin: a reply in the console to a Linear task has Linear's origin and `via: "console"`. A stop's payload names its issue only in the origin, so the workflow run it starts is never taken for one of the task's. Issues and comments on GitHub start runs through the caller workflow's own triggers, so the relay doesn't dispatch them.
- **Registry** (`src/integrations/index.ts`): an integration is registered only when its settings are present. The console and GitHub are always registered.
- **Implementations:**
  - `src/integrations/linear/index.ts` wraps what `linear-agent.ts`, `linear-teams.ts`, `issue.ts`, `sub-issues.ts` and the Linear parts of `runner.ts`, `config.ts`, `console-auth.ts` and `projects.ts` do today. Those files move under `src/integrations/linear/`.
  - `src/integrations/github.ts` covers issues and comments as inputs, and GitHub sub-issues for steps.
  - `src/integrations/console.ts` has only `post` (a thread entry; the console reads it) and `can.converse`.
- **Boundary:** a test fails if any file outside `src/integrations/<name>/` imports that integration's modules, as `specs/observability.md` does for logging.

### Tables (`.factory/relay/migrations/0009_integrations.sql`)
| New table | Replaces | Columns |
| --- | --- | --- |
| `connections` | `workspaces` | `id` (`<integration>:<account>`), `integration`, `account`, `secret_enc`, `refresh_enc`, `bot_user_id` (Feanor's own user, whose events are ignored), `expires_at`, `created_at` |
| `routes` | `links` | `connection_id`, `scope` (the integration's own key, e.g. `team/project`, or `team` for all of it; one route per connection and scope), `repo`, `input` (0 or 1), `output_events` (comma list) |
| `task_origins` | `sessions` | `integration`, `external_ref` (the item's own ID, which with `integration` is the key), `repo`, `issue`, `external_session`, `thread` |
| `step_tasks` | (new) | `repo`, `parent_issue`, `step`, `issue`, `title`, `external_ref` |

The migration copies every `workspaces`, `links` and `sessions` row across (a Linear link becomes an input route with no output events) and keeps the old tables until a later release, so a rollback still works: this release reads the new tables and writes both. Triggers on the old tables copy across what the Worker before it writes, between the migration and the deploy and after a rollback, because Linear replaces a refresh token each time it is used.

### The runner
- **State:** `origin: { integration, ref, session, thread }` replaces `linear`, `agentSession` and `linearThread`. `readState` maps the old fields into `origin`, so saved tasks resume. `linearDescription` becomes `origin.description`.
- **Dispatch:** `run-stage.ts` reads `factory-event`, and still reads `linear-agent` and the `console-*` types for runs dispatched before the change (`legacy.ts`, which also maps an old saved state). `linear-issue.ts` becomes `origin.ts`: the relay's `/runner/issue` and `/runner/attachment` call the origin integration's `reread` and `attachment`.
- **Prompts:** the context line names the origin's `displayName` instead of Linear ("The requester follows this task in Slack…"), and only when it can converse.
- **Steps:** `creates: linear-sub-issues` becomes `creates: steps` (the old value is read as the new one). After breakdown, the runner calls `POST /runner/steps`. The relay creates the step tasks and their tracking issues, then mirrors them through the origin's `mirrorSteps` when `can.steps` is true.

### The console
- `GET /api/integrations` lists what is registered, and `/api/repos/:owner/:repo/connections` reads and changes connections and routes. They replace `/api/linear/teams` and the link routes in `projects.ts`.
- The Integrations page (behavior 7) and "New task" (behavior 2) use shadcn `dialog`, `select` and `switch`.
- Add a project's Linear step becomes optional, with "Recommended" and "Skip". It is the last step before Done, so skipping it finishes the setup.
- **New task** (`new-task.ts`): `POST /api/repos/:owner/:repo/tasks` creates the tracking issue, writes the `task_origins` row and dispatches `requested`. Until the first run saves a state, that row is what shows the task, and a retry asks again from the issue's text.
- **Its images** (`uploads.ts`) are private: a row in `uploads` and an object in the optional R2 bucket, read by a signed-in user who can push to the repository, and by the repository's runs through `/runner/attachment`. The tracking issue links to them, since GitHub can't load them. The alternative, committing them or hosting them at public addresses so GitHub shows them, would publish screenshots of private work.
- **Disconnected** means no route from that account to the repository. `task_origins.account` says which account a task was asked in, so with two Linear workspaces on one repository each task answers in its own.
- Task detail shows the origin with its link (from `describe`), and a Steps list for a parent task.

## Decisions
- **One interface for inputs and outputs vs two.** One. Most integrations are both, and the `can` flags say which parts one offers. An output-only connection is a route with `input` off.
- **Replies go to the origin vs to every connected integration.** To the origin, plus the console. A question asked in three places and answered in two is a race; one place to answer, with the console as the place that always works, is predictable.
- **GitHub stays core, and GitHub Issues is an integration.** The repository, Actions, pull requests and tracking issues are where the factory works, so they aren't optional. Asking for work through a GitHub issue is one way in among several, so it sits behind the interface like Linear.
- **Steps as factory tasks vs leaving them to each integration.** Factory tasks. That is what lets every origin offer them (your answer), and the console can start and track them even where the integration has no child items.
- **One new dispatch type vs one per integration.** One, `factory-event`. The runner shouldn't learn each integration's payload; the relay normalises it.
- **Keep the old tables for a release, written beside the new ones.** A failed deploy can roll back without losing links, sessions or refreshed tokens, and deploy again.
- **Where questions are answered (requester).** In the origin, and in the console, which is the central place for everything. An answer from any other connected integration doesn't count.
- **Steps for a GitHub issue (requester).** GitHub sub-issues, as Linear tasks get Linear sub-issues.
- **The Slack alternative (requester).** Mattermost, the closest open-source match to Slack. The Slack integration's spec uses Slack's message, webhook and slash-command formats, which Mattermost also accepts, so a Mattermost connection can reuse it.

## Assumptions
- A step's "Start step" button is enabled once the pull request of the step before has merged, not as soon as it opens.
- Output events are chosen per connection, not per task.
- The console is always registered and can't be disconnected.

## Out of scope
- The Slack and Jira integrations themselves. Each gets its own short spec after this one ships, as the first users of the contract.
- Mattermost, beyond what the Slack integration's formats already give it. It is covered in Slack's spec.
- Starting the next step automatically when the one before merges.
- Moving task state out of the tracking issue's state comment into D1 (`AGENTS.md`).
- Email as an output.

## Validation
Every step passes the checks in `AGENTS.md`. Then:
1. **Contract and Linear behind it.** The existing Linear tests pass unchanged, moved where the code moved. A migration test copies seeded `workspaces`, `links` and `sessions` rows and reads them back through the new tables. The boundary test passes. Live: a sandbox task from Linear runs end to end (question, reply, approval, sub-issues) after deploy.
2. **Runner.** Runner tests: `readState` maps an old saved state into `origin`; `factory-event`, `linear-agent` and `console-*` all resolve to the same task; the prompt names the origin. Live: a task started before the deploy resumes after it.
3. **Standalone.** Console tests for New task and the optional Linear step. Live: a new sandbox repository added without Linear runs a task from the console, including a question answered in the console.
4. **Steps and outputs.** Relay tests: steps are created for a console, GitHub and Linear origin, and mirrored only where `can.steps` is true. An output connection gets exactly its chosen events. Live: a multi-step spec from a GitHub issue creates GitHub sub-issues and console steps.

## Delivery
1. **The contract, and Linear behind it.** The full `Integration` interface, the registry, the Linear, GitHub and console implementations on the relay side, the new tables with the copy migration, and the boundary test. Nothing changes for users.
2. **An integration-free runner.** `origin` in task state, `factory-event`, `origin.ts`, origin-neutral prompts, and `creates: steps`. Nothing changes for users.
3. **Standalone Feanor.** New task in the console, Linear optional in Add a project, the Integrations page, and answering from the console for every origin.
4. **Steps for every origin, and outputs.** Step tasks with the console's Steps list and Start step, GitHub sub-issues, and output-only connections with their events.
