# Feanor console

A web console for watching and steering the factory: tasks, their threads and gates, the blueprint, automations and runs. The relay Worker hosts it, behind "Sign in with GitHub".

- **Data:** task state comes from the hidden state comment on each tracking issue (read with `readState` from `.factory/runner/state.ts`); runs from the GitHub Actions API. No database.
- **Actions:** reply, approve, retry and stop send a `factory-event` `repository_dispatch` (`replied`, `approved`, `retry` or `stop`), which `.github/workflows/factory.yml` and `run-stage.ts` handle. Stop also cancels the in-flight Actions run.
- **API:** the relay Worker's `/api` routes. The Worker holds the GitHub credentials; the browser never sees them. Every request needs a console session from "Sign in with GitHub" (`/console/auth/start`). A repository is visible when it is linked, has the App installed and your GitHub account can read it (cached 60 s); routes are `/api/repos`, `/api/repos/:owner/:repo/...` and `/api/tasks?scope=all`, and a hidden repository is a 404. Actions are attributed to your GitHub login. "Visible" means you can push to it (push, maintain or admin), since the console can act on tasks.
- **Address:** the console routes by path with [TanStack Router](https://tanstack.com/router) (code-based routes in `src/router.tsx`, the logic they call in `src/lib/routes.ts`; `specs/console-router.md`). `/all` is the all-repositories view (waiting on you, running or failed, across every visible repository, each row labelled by repository) and `/all/activity` their activity; `/r/owner/name/tasks`, `/activity`, `/blueprint`, `/automations`, `/runs` and `/reviews` are one repository's views (`/r/owner/name` is replaced with its tasks), and `/r/owner/name/tasks/9` opens a task, `/r/owner/name/tasks/9/activity` its Activity tab, and `/r/owner/name/traces/<id>` one stage run's trace. The bare `/` opens `/all`. `/add` is **Add a project** (the repositories the App is installed on), and `/add/owner/name` its steps for one repository (`specs/add-a-project.md`). `all`, `add` and `r` are top-level, so none of them is read as an owner. Links are real paths, so a new tab or Copy link opens the same page, and a plain click moves without a reload. Old `#/…` links (`#/owner/name/activity?level=error`) are rewritten to their path, filters included, when the console loads. A path the console doesn't know, like a repository you can't see, shows "Not found or no access" and keeps its address. The repository in the address matches without regard to case, and the address is then rewritten to the API's spelling. The switcher in the sidebar header lists your visible repositories and "All repositories", and changes the address; every view and action uses the repository in it. A repository that fails to load in the all view gets a "Couldn't load owner/name" note with a retry, and the rest still show.
- **Installable:** `public/manifest.webmanifest` and `public/icons/` make the console an installable app ("Install" in Chrome and Edge, "Add to Home Screen" on phones). The Worker serves them without a session, since browsers fetch them without cookies; everything else needs one. No service worker or offline support.
- **Polling:** every 10 seconds, paused while the tab is hidden. Websockets are a planned follow-up.

## Hosting

The relay Worker serves the console's build (`console/dist`) as [Worker static assets](https://developers.cloudflare.com/workers/static-assets/), from the same origin as `/api`, so there is no CORS and no second deployment. `run_worker_first` is on: the Worker sees every request, answers its own routes (`/api`, `/console/auth`, `/install`, `/signin`, `/runner`, the webhooks) and hands the rest to the build, with the single-page-app fallback, only when the request has a console session. Without one, a page redirects to `/console/auth/start` and back after sign-in; a 401 from `/api` does the same from inside the page, keeping the address. "Sign out" in the sidebar footer goes to `/console/auth/signout`, which clears the cookie and shows a signed-out page. It doesn't return to the console, since GitHub would sign you straight back in.

Deploy, build first, as `wrangler` uploads whatever is in `console/dist`. The build also typechecks the fixtures server, which reads the runner's and the relay's source, so install both first. The relay's `pnpm run build` does all of that:

```bash
cd .factory/relay
pnpm install --frozen-lockfile
pnpm run build   # installs the runner and the console, then builds the console
npx wrangler deploy
```

Feanor's own hosted Worker deploys itself on every push to `main` with Workers Builds; see the README's [Feanor's hosted Worker](../README.md#feanors-hosted-worker).

Once, on the GitHub App: add `<worker>/console/auth/callback` as a callback URL, and set the setup URL to `<worker>/install/github` with "Redirect on update" on. The console uses the App's own user authorization, so it needs `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and `TOKEN_ENCRYPTION_KEY`, which signs the console cookie and encrypts the GitHub token inside it. On the Linear app, add `<worker>/console/auth/linear/callback` as a redirect URL, for Connect Linear.

### Adding a project

`/add` is where a repository joins Feanor (`specs/add-a-project.md`); the README's [Use the hosted Feanor](../README.md#use-the-hosted-feanor) walks through it. Every install path ends there: the GitHub App's setup URL (`/install/github`, after an install or "Add repositories on GitHub"), the Linear install (`/install/linear`), and `/signin/github`. Each step reads live data, so nothing about a half-finished setup is stored: open `/add/owner/name` again to pick it up.

### Self-hosting

- Everything is one Worker: deploy your own from `.factory/relay` with your own GitHub App, D1 database and secrets (the list is in `wrangler.jsonc`). Nothing else needs hosting.
- Anyone who can sign in with GitHub reaches the page, but sees only repositories that have your App installed and that their own GitHub account can push to. Everyone else gets an empty list. Add a project shows only the installations they can reach, and needs admin on a repository to change it.
- Rotating `TOKEN_ENCRYPTION_KEY` signs everyone out. Sessions last 7 days; revoked GitHub access stops showing a repository within 60 seconds.
- On a custom domain, the callback URL on the App must use that domain, because the Worker builds it from the address it was reached on.
- `wrangler dev` and `wrangler deploy` fail if `console/dist` is missing: build the console first.

## Run it against real data

The console reads the relay's data: a local D1 with your `connections`, `routes` and `installations`, and GitHub App secrets that mint installation tokens. There is no token-only shortcut.

```bash
pnpm install --dir .factory/runner --no-lockfile   # the Worker reuses the runner's state and yaml
pnpm install --dir .factory/relay --frozen-lockfile
cd .factory/relay
cp .dev.vars.example .dev.vars   # App secrets, TOKEN_ENCRYPTION_KEY
npx wrangler d1 migrations apply DB --local   # then add a repo through /add on `wrangler dev`
pnpm --dir ../../console build  # the Worker serves this build; wrangler needs it to exist
npx wrangler dev                 # the console and API on http://localhost:8787

cd console
pnpm install --frozen-lockfile
pnpm dev                      # http://localhost:5173 with hot reload, proxies /api and /console/auth to the Worker
```

Signing in locally needs `http://localhost:8787/console/auth/callback` as a callback URL on the App.

Actions are attributed to the signed-in GitHub login. `pnpm fixtures` signs a fake session for `james` (set `FIXTURE_USER` to change it) in its own script, with no GitHub.

## Run it with fixtures

```bash
pnpm install --dir .factory/runner --no-lockfile   # the API code's dependencies (zod, yaml), no relay setup
pnpm install --dir .factory/relay --frozen-lockfile
cd console
pnpm fixtures                 # node fixtures/server.ts: the real API code over a fake GitHub and two linked repositories, port 8787; no relay running
pnpm dev
```

`fixtures/server.ts` is strict TypeScript, run by Node directly and typechecked by `pnpm build` with `tsconfig.fixtures.json` (`pnpm typecheck:fixtures` on its own; it runs `wrangler types` in the relay first). Its types are in `fixtures/types/`.

The two repositories with tasks are `Jopgood/feanor` (this repository's own `.factory/`) and `Jopgood/marky` (`fixtures/marky/.factory/`, a shorter blueprint with other automations). The fake user exists only in this script, which is never deployed. `FIXTURES_EMPTY=1` seeds no tasks, `FIXTURES_NO_REPOS=1` connects no repositories to Linear, `FIXTURES_BROKEN=1` makes `Jopgood/marky` fail to load (the retry note in the all view), and `FIXTURES_NO_LINEAR=1` signs in without a Linear workspace (Connect Linear), and `FIXTURES_NO_IMAGES=1` leaves out the image storage. A task from **New task** starts, and after a few seconds its triage stage asks a question to answer. What is posted to Linear is printed. `Jopgood/feanor` #14 has three delivery steps: one merged, one to start and one waiting for it. **Chat (example)** on its Integrations page is an output-only integration that exists only here.

Add a project runs the relay's real `/api/projects/*` routes over an in-memory D1 (the relay's migrations on `node:sqlite`) and the fake GitHub and Linear in `fixtures/projects.ts`: `Jopgood/notes` is new, `Jopgood/website` already has `.factory/factory.yaml`, `Jopgood/archive` has no admin, and `acme/api` is half done, with its setup pull request blocked by a required check and an installation without the Secrets permission. Opening, merging and setting the secret change that world until the script restarts. The secret's fake GitHub opens the sealed box with its own key, and the script refuses any secret request with a field other than `name`, `encrypted_value` and `key_id`.

Replying, approving, retrying and stopping all work against the fixtures, which is how the screenshots in `screenshots/` were taken.

## Other

- `pnpm build` typechecks the console and the fixtures server, then builds; `pnpm test` runs the formatting, session, router, sealing and activity tests. `testing/register.ts` lets those tests load the data-table blocks' modules, which import with `@/` and no extensions.
- The Activity view (`/all/activity`, `/r/owner/name/activity`) is built from the [data-table-filters](https://data-table.openstatus.dev) blocks in `src/components/data-table/` and `src/lib/{data-table,store,table-schema,filters}/`, added with `npx shadcn@latest add @data-table-filters/<block>` (`components.json` lists the registry). They are source we own, trimmed to what the Activity view uses: add a block again with the CLI to get back a part that was removed. The local changes are marked in `data-table-infinite.tsx` (`className`, `emptySlot`, `import.meta.env`) and `live-button.tsx` (pauses while the tab is hidden). The view's parts are in `src/components/activity/`, one per file, with its hooks in `src/hooks/use-activity-*.ts`, `use-live-marker.ts` and `use-refresh-every.ts`, and the logic they share in `src/lib/activity-*.ts`. Its requests are in `src/data/activity.ts` (the table's query options, with a transport that fetches through `src/data/client.ts`) and `src/data/pull-requests.ts` (`usePullRequest`, for the row links). The table is defined in `src/lib/activity-schema.ts`, its filters, sort, open row and Live live in the address's query through the `data-table-nuqs` block (`src/lib/store/adapters/nuqs/`, with nuqs's `tanstack-router` adapter in the root route, `src/components/app/Shell.tsx`), replacing the history entry so Back leaves the view; the page cursor stays out of the address. The block's `server.ts` (Next.js only) isn't kept, and the empty-string handling in `index.ts` and the key prefix from `src/data/keys.ts` in `create-query-options.ts` are marked local changes. The local change in `controls.tsx` and `data-table-provider.tsx` keys the filter panel's state by table (`getControlsKey`). A task's Activity tab (`/r/owner/name/tasks/9/activity`, `TaskTimeline.tsx`) is the same table for that task, oldest first: its request always names the repository, issue and order (`taskActivityQuery`), it polls every 5 seconds while the task runs and for a minute after, and it leaves the Live or Refresh every choice alone. Its layout is the table `task-activity`, whose filter panel starts closed (`defaultControlsOpen`, a local change in `data-table-infinite.tsx`, `data-table-provider.tsx` and `controls.tsx`). The sidebar's health badge (`components/app/FlagsBadge.tsx`, `src/data/open-flags.ts`) counts the open watchdog flags of the scope shown and links to the view with `flag=open`. With `pnpm fixtures` it shows a few hundred seeded rows, with one open flag (marky #3) and cleared ones on the running tasks.
- A run trace's page (`/r/owner/name/traces/<id>`, `src/views/Trace.tsx`, parts in `src/components/trace/`; `specs/run-traces.md`) loads the spans first, and the full transcript only when a span is opened. The relay sends it gzipped and the browser unpacks it. `src/lib/trace-tree.ts` has the tree, filters and bars, and `src/lib/trace-content.ts` picks a span's input and output from the transcript's lines, as text or as a PNG, JPEG, GIF or WebP, never as HTML. The open span, the search and "Errors only" are in the address (`span`, `q`, `errors`; `src/lib/trace-search.ts`). `fixtures/traces.ts` seeds one with a nested subagent, an error and images (feanor #10), one that failed (#7), one interrupted (#8), one without its full content (#9) and one that expired (#2).
- The **Reviews** page (`/r/owner/name/reviews`, `src/views/Reviews.tsx`, parts in `src/components/reviews/`, `src/data/reviews.ts`; `specs/review-measures.md`) shows the relay's measures, with presets as columns. The period is in the address (`days=30`, `90` or `all`; `src/lib/review-period.ts`), and the rows and labels are in `src/lib/reviews.ts`. The same folder has a task's findings, outcomes and review comments. `fixtures/reviews.ts` seeds a finding with every outcome (feanor #10), one left open at merge with its trace expired (#2), a review with no findings (#15), a pull request closed without merging (#6) and older merged ones; marky has no reviews.
- Preferences are in one zustand store, `src/lib/preferences.ts`, kept in `localStorage` under `feanor:preferences` (version 1) and checked with zod field by field on read (`src/lib/schemas/preferences.ts`): each table's column order and visibility, filter panel and recent searches (both Activity views share the table `activity`), the Live or Refresh every choice, and the Claude secret marks. The data-table blocks reach it through `useLocalStorage`, which throws in development for a key the store doesn't know. The first load without the key imports the keys from before (`data-table-*`, `feanor.activity.refresh`, `feanor:secret-done:*`) and deletes them, and a change in one tab shows in the others.
- **New task** (`src/components/new-task/`, `src/data/new-task.ts`; `specs/integrations.md`) is in the header on a repository's pages. An image is uploaded when it is added, with a placeholder in the text until then (`src/lib/new-task.ts`), and the description holds its address on this console.
- The **Integrations** page (`src/views/Integrations.tsx`, parts in `src/components/integrations/`, `src/data/integrations.ts`) and Add a project's optional step share one form. Nothing names Linear in the code: the names, scopes and sign-in links come from `GET /api/integrations`. An integration that can post events also has its events chosen there. None of the relay's own can yet, so the fixtures add an example one.
- Not yet: toggling automations, websockets, mobile layouts. The "..." menu from the mock is shown but disabled.

## Design system registry

`registry.json` and `registry/feanor/` publish the console's look as a shadcn `registry:style` named `feanor` (tokens, Geist fonts, and the `status-badge`, `section-header`, `figure-caption` and `blueprint-surface` items). The console imports those same files through the `@feanor/*` alias, so there is one copy.

```bash
pnpm registry:build   # shadcn build: writes console/public/r/*.json (git-ignored)
# in a Vite + shadcn project:
npx shadcn@latest add /path/to/console/public/r/feanor.json
```

Build only: the registry's namespace and hosting are not decided, so nothing is hosted or published to npm. `registry/registry.test.ts` fails if `registry.json` drifts from the tokens in `src/index.css`.
