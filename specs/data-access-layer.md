# A data access layer for the console and the relay

Part of JOP-138. Approved answers: the requester accepted every recommendation in the interview (December 2026).

## Summary
Data access is spread out on both sides. In the relay, 14 files hold their own SQL, each route applies its own access filter, and two access checks (`visibleRepos` in `console-auth.ts`, `accessWhere` in `activity-query.ts`) read Linear's `links` table. In the console, views and components build their own requests through `usePoll`, `useLoad` and `lib/api.ts`, and only the Activity view uses TanStack Query. This change gives each side one layer that all data goes through. In the relay, every SQL statement sits in `src/data/`, and every function over a per-repository table takes an `Access` value that is decided once per request and reads no integration table. In the console, `src/data/` holds the one `fetch`, zod-parsed responses, a key factory and TanStack Query options and mutations, so every view runs on TanStack Query.

## Behavior

### Relay
1. **Visible repositories.** A signed-in user sees a repository when the GitHub App is installed on it (it has a row in `installations`) and the user's own token can push to it (push, maintain or admin), as checked today. A row in `links` is no longer needed, so a repository with the App installed and no Linear link shows in the switcher, in All repositories and in `/api/repos`. The 60-second cache per user stays.
2. **Activity rows with a repository** are visible to a user only when that repository is one of theirs (case-insensitive), as today.
3. **Activity rows with no repository** (`repo IS NULL`) are visible to a user only when the row's `account` is one of the user's `accounts`. Today `accounts` is the Linear workspace from Connect Linear (`org` in the session cookie), or nothing. A user who hasn't connected Linear sees no rows without a repository. This applies to the Activity list, facets, chart and every other `/api/activity` route.
4. **`/api` access.** Each `/api` request builds one `user` access from the session, before any route runs. A request for a repository that isn't in `access.repos` answers 404 "Not found." for every route under `/api/repos/owner/name/…`, `/api/projects/owner/name/…` and `/api/activity`, as today.
5. **`/runner` access.** Each `/runner` request builds one `run` access from the verified OIDC token: the token's repository (lowercase) and run ID. A runner call can read and write only that repository's `steps`, `budgets`, `sessions` and `activity` rows. A body or query that names another repository (for example `GET /runner/activity?repo=…`, a trace or budget for another repository) gets no rows, or a 404, not the other repository's data.
6. **System access.** Webhooks (GitHub, Linear), GitHub App install events, deliveries and the `scheduled` handler (watchdog, retention) use a `system` access, with a short reason for logs (for example `"github webhook"`, `"watchdog"`). It sees every row.
7. **No change to the `/api` or `/runner` responses** apart from 1 and 3: same paths, shapes, status codes and error texts.

### Console
8. **Every request goes through `src/data/`.** No `fetch` call and no `/api` path is outside it.
9. **Polling.** Every query that polls today refetches every 10 s through `refetchInterval`, and stops while the tab is hidden (TanStack Query's `refetchIntervalInBackground: false`, the default). Today's polls: `/api/me`, `/api/repos`, all tasks, a repository's tasks, runs, blueprint and automations, a task's detail (steps) and its pull request. The Activity view keeps its Live or Refresh-every setting.
10. **One repository's data never shows under another's.** Changing repository or task shows the new key's data or Loading, never the previous key's data (no `placeholderData: keepPreviousData` across repositories).
11. **Failures.** A failed poll keeps the last data and shows the error, as `usePoll` does today. A 401 still shows the signed-out state. A 404 on a repository's data still shows "Not found or no access".
12. **Mutations invalidate what they change.** A task action (reply, approve, retry, stop) or a review invalidates that task's detail and pull request, the repository's tasks and all tasks. Add a project's mutations (save or remove a link, open or merge the setup pull request, put a secret) invalidate that repository's project state, the project list and `/api/repos`.
13. **Route loaders** for `/r/$owner/$name/*` and `/r/$owner/$name/tasks/$issue` start the repository's and the task's queries (`prefetchQuery`) without blocking rendering, so a direct link starts its requests before the components mount.
14. Every view looks and behaves as it does today.

## Technical design

### Relay (`.factory/relay/src/`)

**`data/access.ts`**: the `Access` type lives in `types/access.ts`:

```ts
type Access =
  | { kind: "user"; login: string; repos: string[]; accounts: string[] } // /api, from the session
  | { kind: "run"; repo: string; runId: string | null }                  // /runner, from the OIDC token
  | { kind: "system"; why: string };                                     // webhooks, cron
```

- `userAccess(env, session, fetchImpl, now, ctx)`: today's `visibleRepos`, reading `installations` (all rows, no access: this is how access starts) instead of `links JOIN installations`, then the push check and the cache. `accounts` is `session.org ? [session.org] : []`.
- `runAccess(claims)`: from `callerRun`'s result.
- `systemAccess(why)`: the only way to make a `system` access.
- `canSee(access, repo)`, and `accessWhere(access): Sql`, the one SQL filter:
  - `user`: `lower(repo) IN (…repos) OR (repo IS NULL AND account IN (…accounts))`
  - `run`: `lower(repo) = ?`
  - `system`: `1 = 1`
- Writes take access too: a write to a repository that `canSee` rejects throws an `AccessError` (404 in `/api` and `/runner`).

**Modules, on top of `db.ts`** (each holds its SQL and its row schemas from `schemas/d1.ts`):

| Module | Tables | Takes `access` | Moves from |
| --- | --- | --- | --- |
| `data/activity.ts` | `activity` | yes | `activity-query.ts` (the SQL; the filter parsing stays), the insert in `log.ts`, the reads in `runner-activity.ts`, `watchdog.ts` (open flags, causes, retention) |
| `data/tasks.ts` | `steps`, `budgets` | yes | `steps.ts`, `api.ts`'s `stepsFor` |
| `data/sessions.ts` | `sessions` | yes | `linear-agent.ts`, `runner.ts`, `runner-activity.ts`, `review.ts`, `issue.ts` |
| `data/installations.ts` | `installations` | yes | `github-app.ts`, `steps.ts`, `review.ts`, `config.ts`, `projects.ts` |
| `data/linear.ts` | `links`, `workspaces` | `links`: yes; `workspaces`: no | `projects.ts`, `config.ts`, `linear-agent.ts`, `github-app.ts` (JOP-130 replaces this module) |
| `data/deliveries.ts` | `events` | no | `deliveries.ts` |

- Each function over a table with a `repo` column takes `access` as its first argument and applies `accessWhere` or `canSee`. `workspaces` (credentials keyed by workspace) and `events` aren't per repository.
- `activity.ts`'s log insert takes the access of its caller. The logger (`log`, `logIn`) keeps its signature and calls the insert with `systemAccess("log")`: logging writes what happened and is not a read path, so it stays usable from every code path.
- **Entry points:** `api.ts` builds the `user` access once at the top of `handleApi` and passes it down: `activityApi`, `tasksForAll`, `handleProjects` and the repository routes take `access` instead of a `repos()` callback. `runner.ts` builds the `run` access once in place of `callerRepo` and passes it to `handleSteps`, `handleTrace`, `handleBudget`, `handleSubIssues`, the activity routes, the issue and attachment routes. `index.ts` makes the `system` access for webhooks, the GitHub App install events and `scheduled`.
- Today's `activity-query.ts` keeps the query parsing and the page logic that isn't SQL (`filterWhere`, `bucketMs`); the statements move to `data/activity.ts`. `accessWhere(repos)` goes.
- **The runner's Linear routing** (`linkedOrg` in `config.ts`, for attachments and issues) moves into `data/linear.ts` with the rest of the `links` SQL, and takes the `run` access, but its logic doesn't change (see Out of scope).
- **Guard tests** (`data/layout.test.ts`): reads every non-test `.ts` file under `src/` and fails when `prepare(` appears outside `src/data/`, or `systemAccess(` outside `index.ts`, `log.ts` and `src/data/`, or `links`/`workspaces` appears in `data/access.ts`.

### Console (`console/src/`)

```
src/data/
  client.ts         the one fetch: get(path, schema), send(method, path, schema, body?), ApiFailure; the path helpers from lib/api-paths.ts
  keys.ts           the key factory: keys.me(), keys.repos(), keys.tasks.all(), keys.repo(repo).tasks(), .task(issue), .pr(issue), .runs(), .blueprint(), .automations(), keys.projects.list(), .project(repo), keys.linear.teams(), keys.activity(…)
  me.ts  repos.ts  tasks.ts  steps.ts  pull-requests.ts  runs.ts  blueprint.ts  activity.ts  projects.ts
```

- **Each resource module** exports its zod schemas (`z.looseObject`, only the fields the console reads) with `export type X = z.infer<typeof X>` in `src/lib/schemas/` or beside it in the module, per AGENTS.md's one-file-per-source rule; `queryOptions` functions (`tasksQuery(repo)`, `taskQuery(repo, issue)`, …) with `refetchInterval: POLL_MS` where today polls; and mutation hooks (`useTaskAction`, `useSendReview`, `useSaveLink`, …) whose `onSuccess` invalidates the keys in behavior 12.
- **`activity.ts`** owns the data-table query options from `lib/data-table/create-query-options.ts`, giving it a `transport` that fetches through `client.ts`, so the data-table block makes no request of its own. `hooks/use-activity-table.tsx` takes the options from there.
- **Callers move:** `router.tsx` (all tasks), `components/app/Shell.tsx` (`me`, `repos`), `views/Repo.tsx` (tasks, runs, blueprint, automations), `components/StepsTable.tsx`, `components/PullRequestPanel.tsx` and `hooks/use-pull-request.ts`, `views/AddProject.tsx` and `components/add-project/{RepoList,LinkStep,DoneStep}.tsx`, `hooks/use-repos.ts`, and the action buttons that call `lib/api.ts`. They call `useQuery(xQuery(…))` and the mutation hooks.
- **The router's `QueryClient`** is passed as router context (`createRootRouteWithContext<{ queryClient: QueryClient }>()`), and the repository and task routes' `loader`s call `queryClient.prefetchQuery` with the same options, without awaiting.
- **Deleted:** `lib/api.ts` (its types become the modules' `z.infer` types), `lib/api-paths.ts`, `lib/poll.ts`, `hooks/use-load.ts`.
- **Guard test** (`src/data/layout.test.ts`, in `pnpm --dir console test`): fails when `fetch(` or `"/api` appears in a non-test file outside `src/data/`, or `usePoll`/`useLoad` appears anywhere.
- **AGENTS.md** (Console, State): server data goes through `src/data/`: one module per resource with its schemas, query options and mutations, keys from `keys.ts`, and no `fetch` elsewhere. A Relay paragraph under "Where things live" or TypeScript: SQL lives in `src/data/` only, and each function over a per-repository table takes `Access`.

## Decisions
- **Visible repositories start from `installations`**, not `links JOIN installations`: it fits console-first (a project exists once the App is installed), and it removes the second access check that reads Linear's table.
- **Rows with no repository are scoped by `accounts` from the session**, not by `links` or hidden from everyone: the user proved membership of the Linear workspace at Connect Linear, so this reads no integration table. It is stricter than today, where anyone with a repository linked to that workspace saw its rows. Hiding them would lose the Linear setup errors that Add a project users need.
- **An explicit `system` access**, created only at the entry points, not an optional `access` argument: no data function can be called without deciding access, and the guard test keeps `system` from spreading.
- **`Access` as the first argument of each data function**, not a request-scoped data object: plain functions keep the modules testable with `testing.ts`'s fake D1, and the type makes the filter impossible to skip.
- **Relay layer covers D1 only**: GitHub and Linear API calls stay where they are; they are scoped by the repository the route already checked.
- **Two steps, relay first**: the relay step holds the security change and the cross-repository tests, and the console step builds on an API that doesn't change shape. Keeping the `/api` shapes lets each step ship alone.
- **Loaders prefetch, they don't block**: today's pages render Loading per panel; blocking the route would change that and gain little.
- **Guard tests over lint rules**: no lint setup exists for these packages; a test that reads the files runs in the existing checks.

## Assumptions
- The log insert (`log.ts`) uses a `system` access internally, so logging works from every path without threading access through every caller.
- `accounts` holds at most the one Linear workspace from the session cookie until JOP-130 adds more integrations; a user who connected Linear in another browser sees no-repository rows only after Connect Linear in this one.
- The activity `account` column holds the Linear organization ID, the same value as the session's `org`.
- A runner call that names another repository gets a 404 where the route takes a repository from its body or query, and an empty list where it filters rows (for example `/runner/activity`), matching each route's existing not-found answer.
- Polling stays at 10 s (`POLL_MS`); the Activity view's own refresh setting is unchanged.
- Response schemas in the console parse with `z.looseObject` and fail to an `ApiFailure` naming the path, shown like any failed request.

## Out of scope
- Moving the runner's Linear routing (`linkedOrg` for attachments and issues) behind the Integration contract: JOP-130. It finds where to post and doesn't decide who sees what.
- Replacing `links` with `connections`: JOP-130.
- Task timelines and the health badge: JOP-127.
- Changing any `/api` or `/runner` response shape, or the D1 schema (no migration).
- Scoping GitHub or Linear API calls through the layer.

## Validation
- **Relay, access** (`data/access.test.ts`): `userAccess` returns a repository with the App installed and push access and no `links` row; drops one without push; `accessWhere` for each kind, including a no-repository row with a matching and a non-matching `account`.
- **Relay, `/api` isolation** (`api.test.ts`): with the fake D1 holding repositories A and B and a user who can push only to A, every `/api` route (`/api/repos`, `/api/tasks?scope=all`, each `/api/repos/B/…` GET and POST, each `/api/projects/B/…`, each `/api/activity` route with `repo=B` or no filter) returns no B data, and B's no-repository rows under another account don't show.
- **Relay, `/runner` isolation** (`runner.test.ts`): a token for A calling every `/runner` route with B in the body or query gets no B rows and writes no B rows (steps, budgets, traces, sub-issues, activity, issue, attachment, token).
- **Relay, guards**: `data/layout.test.ts` as above.
- **Console**: `src/data/*.test.ts` check the key factory, that each mutation invalidates the keys in behavior 12 (with a `QueryClient` spy), and that a response that doesn't parse becomes an `ApiFailure`; `src/data/layout.test.ts` as above.
- **Console, by hand**: `pnpm --dir console fixtures` and `pnpm --dir console dev`; switch repositories and tasks (no stale data), hide the tab and see no requests in the Network panel, run a task action and see the task refresh.
- **Checks**: every command in AGENTS.md's Checks passes, and the CI conformance step still passes.

## Delivery
1. **Relay data layer.** `src/data/` with `Access`, the modules and the guard test; `visibleRepos` and the activity filter move off `links` (behaviors 1–7); every route and handler calls the modules; the `/api` and `/runner` isolation tests; the relay note in AGENTS.md. Verifiable by the relay tests and checks; the console works unchanged against it.
2. **Console data layer.** `src/data/` with the client, key factory, resource modules and the guard test; every view on TanStack Query with loaders; `lib/api.ts`, `lib/api-paths.ts`, `lib/poll.ts` and `hooks/use-load.ts` deleted; the console note in AGENTS.md (behaviors 8–14). Verifiable by the console tests, the checks and the by-hand run on the fixtures server.
