# One hosted console for every linked repository

## Summary
The console becomes one hosted app served by the relay Worker, behind "Sign in with GitHub". It lists the repositories you have linked and can access, has a working repository switcher, an all-repositories task view, and carries the repository in the address. Nothing reads `GITHUB_REPO` or `CONSOLE_USER`, and the localhost-only rule goes. Part of JOP-51.

## Behavior
1. **Sign-in.** The Worker serves the console build. Without a valid console session, `/api/*` returns 401 and the page redirects to "Sign in with GitHub" (the GitHub OAuth flow already used by `/setup`). After sign-in it returns to the original address.
2. **Console session.** A signed cookie, separate from `feanor_session`, holds the GitHub login, user id and the user's OAuth token (encrypted, as other stored tokens are). `/api/me` returns the login. Sign-out clears it.
3. **Visible repositories.** One function, `visibleRepos(env, user)`, returns repositories that are (a) in `links`, (b) have a GitHub App installation, and (c) the user's GitHub account has at least read access to, checked with the user's token (GitHub repository API).
   - Any workspace counts; the GitHub check is the boundary.
   - The result is cached per user for 60 seconds. Revoked access stops working within that time.
   - Linked and allowed: visible. Linked but no access: hidden, and 404 on scoped routes. Not linked: 404.
4. **Scoped routes.** `/api/repos` lists visible repositories. Existing reads and actions move to `/api/repos/:owner/:repo/...` (tasks, runs, blueprint, workers, automations, dispatches, cancel, reply, approve, retry, stop, send review). Every one calls `visibleRepos` first, reads and actions alike. `?repo=` and the `GITHUB_REPO` / first-linked fallbacks are removed.
5. **Actor.** Actions use the signed-in GitHub login as `actor`. No Linear identity is required.
6. **All-repositories view.** `/api/tasks?scope=all` fans out over visible repositories with each installation token and the existing TTL cache. It returns tasks that are either (a) waiting on a reply or approval and requested by you, or (b) running or failed and requested by you. A task with an unknown requester is included. Each row carries its repository.
   - If one repository fails or times out, the rest are returned with `errors: [{repo, message}]`. The console shows "Couldn't load owner/name" with a retry on that one.
7. **Address.** `#/owner/name/tasks` (and `/blueprint`, `/automations`, `/runs`); `#/all` is the all-repositories view. The bare address opens `#/all`. An unknown or inaccessible repository shows "Not found or no access" with the switcher still usable. A link opens the same repository and view.
8. **Switcher.** The sidebar header lists visible repositories plus "All repositories". Choosing one changes the address. The PR panel and send review use the repository from the address, not a constant. The hard-coded `Jopgood/feanor` is removed.
9. **Per-repository views** show that repository's own blueprint and automations from its `.factory/`.
10. **Adding a repository** is the console's **Add a project** flow (`#/add`), specified in [`add-a-project.md`](add-a-project.md); it appears in the switcher once its steps are done. `/setup` is retired and redirects there.
11. **Local development.** `pnpm fixtures` / `pnpm dev` runs with a fixed fake user and two fixture repositories, with no GitHub. It must not be reachable in production: the fake user is enabled only by an explicit dev flag in `.dev.vars` and the Vite dev server.

## Technical design
- `.factory/relay/src/console-auth.js` (new): GitHub OAuth start/callback for the console (reusing the `setup.js` helpers), cookie sign/verify, `visibleRepos`, and the 60 s per-user cache.
- `.factory/relay/src/api.js`: remove `isLocal`, `CONSOLE_USER`, `GITHUB_REPO` and the `resolveRepo` fallbacks. Add a router for `/api/repos/:owner/:repo/*` that runs auth and `visibleRepos` once, then the existing handlers with the resolved repository. Add `/api/repos` and `/api/tasks?scope=all`.
- `.factory/relay/src/index.js`: route `/console/auth/*` and `/api/*` first, then fall through to static assets.
- `.factory/relay/wrangler.jsonc`: add `assets` pointing at `console/dist` with SPA fallback, `run_worker_first` for the API, setup, install and auth paths. Remove `GITHUB_REPO` from `vars`. Document the GitHub App's user-authorization callback for the console.
- `console/src`: repo-aware hash router (`/all`, `/:owner/:repo/:view`), switcher in the sidebar header, all-repositories list with per-repository error rows, "no access" page, sign-in redirect on 401. API client takes the repository from the route.
- Fixtures (`console/` fixtures server): two repositories with different blueprints and automations, plus tasks for each.
- Docs: `console/README.md`, `specs/feanor-console.md` updated.

## Decisions
- **Sign-in: GitHub OAuth** over Cloudflare Access (extra service for self-hosters) and Linear OAuth (no way to check GitHub access).
- **Access check: user's token against GitHub, cached 60 s** over a check on every request (slower, rate-limit cost) and over trusting links alone (no per-person boundary).
- **Separate console cookie** over reusing `feanor_session`, which is a Linear-org session with no GitHub user.
- **Fan-out for all-repositories** over a D1 task index: no new state to keep in sync.
- **Worker static assets** over a separate Pages project: one deployment, same origin, no CORS.
- **Partial results** for the all view over failing it whole.

## Assumptions
- The GitHub App can request user authorization for the console callback; the user token's repository access check is enough to mean "can access".
- "Requested by you" is matched by the task's requester GitHub login where known; where the task only knows a Linear user, it is shown (unknown requester).
- Cache is in-memory per Worker isolate, so the 60 s bound is approximate.
- No Linear workspace tie-in.

## Out of scope
- Single mode (already retired).
- Creating tasks from the console.
- Analytics beyond the all-repositories task list.
- Roles beyond GitHub read access (e.g. who may approve or stop).

## Validation
- Relay tests: `visibleRepos` for linked and allowed, linked but no access, not linked; cache expiry and revoked access; 401 without a session; scoped routes 404 for hidden repositories on reads and actions; actor is the GitHub login; `scope=all` returns rows labelled by repository, excludes others' tasks, and returns partial results with `errors` when one repository fails.
- Console tests: router parses `#/all` and `#/owner/name/view`; bare address goes to `#/all`; unknown repository shows the no-access page; switcher changes the address.
- Checks from `AGENTS.md` pass.
- Screenshots from `pnpm fixtures` / `pnpm dev` with two repositories: the switcher, the all-repositories view, a per-repository view.

## Delivery
1. **Access and API.** `console-auth.js`, scoped routes, `/api/repos`, `scope=all`, removal of `CONSOLE_USER`, `GITHUB_REPO` and the localhost rule, with relay tests. Verifiable by tests.
2. **Hosting.** Worker static assets, sign-in redirect and sign-out, wrangler config and docs. Verifiable by deploying the Worker and signing in.
3. **Console UI.** Router, switcher, all-repositories view, no-access page, two-repository fixtures, tests and screenshots.
