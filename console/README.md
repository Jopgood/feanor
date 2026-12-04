# Feanor console

A web console for watching and steering the factory: tasks, their threads and gates, the blueprint, automations and runs. Local only for now.

- **Data:** task state comes from the hidden state comment on each tracking issue (read with `readState` from `.factory/runner/state.mjs`); runs from the GitHub Actions API. No database.
- **Actions:** reply, approve, retry and stop send `console-reply`, `console-approve`, `console-retry` and `console-stop` `repository_dispatch` events, which `.github/workflows/factory.yml` and `run-stage.mjs` handle. Stop also cancels the in-flight Actions run.
- **API:** the relay Worker's `/api` routes. The Worker holds the GitHub credentials; the browser never sees them. Every request needs a console session from "Sign in with GitHub" (`/console/auth/start`). A repository is visible when it is linked, has the App installed and your GitHub account can read it (cached 60 s); routes are `/api/repos`, `/api/repos/:owner/:repo/...` and `/api/tasks?scope=all`, and a hidden repository is a 404. Actions are attributed to your GitHub login. The console UI still calls the old routes until the console UI step of JOP-51 lands.
- **Polling:** every 10 seconds, paused while the tab is hidden. Websockets are a planned follow-up.

## Run it against real data

The console reads the relay's data: a local D1 with your `links` and `installations`, and GitHub App secrets that mint installation tokens. There is no token-only shortcut.

```bash
pnpm install --dir .factory/runner --no-lockfile   # the Worker reuses the runner's yaml
cd .factory/relay
cp .dev.vars.example .dev.vars   # App secrets, TOKEN_ENCRYPTION_KEY
npx wrangler d1 migrations apply feanor --local   # then link a repo through /setup on `wrangler dev`
npx wrangler dev                 # API on http://localhost:8787

cd console
pnpm install --frozen-lockfile
pnpm dev                      # http://localhost:5173, proxies /api to the Worker
```

Actions are attributed to the signed-in GitHub login. `pnpm fixtures` signs a fake session for `james` (set `FIXTURE_USER` to change it) in its own script, with no GitHub.

## Run it with fixtures

```bash
cd console
pnpm fixtures                 # the real API code over a fake GitHub and one linked repository, port 8787; no relay needed
pnpm dev
```

Replying, approving, retrying and stopping all work against the fixtures, which is how the screenshots in `screenshots/` were taken.

## Other

- `pnpm build` typechecks and builds; `pnpm test` runs the formatting tests.
- Not yet: hosting on the Worker behind Cloudflare Access, `CONSOLE_ALLOWED_EMAILS`, toggling automations, creating tasks, websockets, mobile layouts.
- "New task", the repo switcher and the "..." menu from the mock are shown but disabled.

## Design system registry

`registry.json` and `registry/feanor/` publish the console's look as a shadcn `registry:style` named `feanor` (tokens, Geist fonts, and the `status-badge`, `section-header`, `figure-caption` and `blueprint-surface` items). The console imports those same files through the `@feanor/*` alias, so there is one copy.

```bash
pnpm registry:build   # shadcn build: writes console/public/r/*.json (git-ignored)
# in a Vite + shadcn project:
npx shadcn@latest add /path/to/console/public/r/feanor.json
```

Build only: the registry's namespace and hosting are not decided, so nothing is hosted or published to npm. `registry/registry.test.ts` fails if `registry.json` drifts from the tokens in `src/index.css`.
