# Agent guidance

## Checks

Run these before pushing. CI (`.github/workflows/ci.yml`) runs the same ones on pull requests.

```bash
! grep -rnE --include='*.ts' --include='*.tsx' --exclude-dir=node_modules --exclude=worker-configuration.d.ts '(:[[:space:]]*any\b|\bas[[:space:]]+any\b|<[[:space:]]*any[[:space:]]*[>,]|,[[:space:]]*any[[:space:]]*>)' .factory console/fixtures console/src console/testing   # no explicit any
pnpm install --dir .factory/runner --no-lockfile
pnpm --dir .factory/runner typecheck
node --test .factory/runner/*.test.ts
pnpm install --dir .factory/relay --frozen-lockfile
pnpm --dir .factory/relay typecheck
node --test .factory/relay/src/*.test.ts .factory/relay/src/data/*.test.ts .factory/relay/src/integrations/linear/*.test.ts
pnpm install --dir console --frozen-lockfile
pnpm --dir console build   # typecheck the console and the fixtures server, then build
pnpm --dir console test
```

CI then runs the data-table-filters conformance check against the fixtures server's `GET /api/activity` (the last step of `ci.yml`). To run it yourself, start `pnpm --dir console fixtures`, and in a clone of [openstatusHQ/data-table-filters](https://github.com/openstatusHQ/data-table-filters) at the commit `ci.yml` pins: `pnpm install --filter '@dtf/registry...' --ignore-scripts`, then `pnpm --filter @dtf/registry conformance http://localhost:8787/api/activity/schema`.

Pass the test files, not the folders: Node 22 reads a folder path as a file. Install the runner and the relay before building the console: the fixtures server's typecheck reads their source, their `zod`, and the Workers types that `wrangler types` writes.

## Where things live

Anything that changes on its own schedule, rather than with the code, is stored outside the repository: in the relay's D1 (`.factory/relay/migrations/`), and the transcripts of run traces in its R2 bucket. A self-hoster's relay has its own D1 and R2, so they choose where their data lives.

- **Outside the repository:** task state, step records, run traces, reviews and their findings, cost and budget spent, and settings that are tuned rather than reviewed (preset, model, effort, budget), along with blueprints and prompts shared across repositories. Don't add new state to the hidden state comment on the tracking issue; it is the small resume point only, until task state moves to D1.
- **Run traces** (`specs/run-traces.md`): the runner redacts a trace and builds its spans before anything leaves the job (`redact.ts`, `spans.ts`), then uploads both (`trace-upload.ts`). Spans go in D1 and the transcript in R2, through the optional `TRACES` binding: write the row before the object, and delete the object before the row. The Actions artifact is only the fallback. The optional OpenTelemetry export (`trace-export.ts` in the relay) sends only what D1 holds, and its attribute names are all in `trace-attributes.ts`.
- **Images of tasks from the console** (`uploads.ts` in the relay): a row in D1's `uploads`, the image in the same optional `TRACES` bucket under `uploads/`, in the same order as traces. They are private: never put one, or a link that opens it without signing in, where GitHub can read it.
- **Reviews** (`specs/review-stage.md`): `review.ts` decides (diff choice, votes, rounds, route, the posted text) and is pure; `review-run.ts` does the I/O (git, `gh`, the relay, the working folder, the retry); `review-prompt.ts` has the agents' prompts and file formats, which `schemas/review-files.ts` parses. Every review and its findings go in D1 through `POST /runner/reviews`; the task state keeps only `outputs.review`. The runner loads a review's prompt, lenses, worker and hook when the job starts, and reads `AGENTS.md` and `REVIEW.md` from the default branch: never read them from the checkout later.
- **In the repository:** what changes with the code: `AGENTS.md`, checks, rules and gates tied to the code, and skills and prompts that describe the codebase. `REVIEW.md` says what a review of this repository looks for. A change to these is reviewed in a pull request.
- **Feanor's defaults** (`.factory/` here) change only with a release, through the version tag.

Settings resolve in one place, in this order: Feanor's defaults, then the relay's settings (once they exist; today settings are in `factory.yaml`), then the repository's own files, so a repository's code-bound rules always win.

## TypeScript

The runner (`.factory/runner/`), the relay Worker (`.factory/relay/src/`), `.factory/migrate.ts` and the console's fixtures server (`console/fixtures/server.ts`) are strict TypeScript, and no JavaScript remains outside config files that must be JavaScript. Node 22 runs the `.ts` files directly by stripping types, and Wrangler bundles the relay from `src/index.ts`, so there is no build step and no `dist/`. `tsc` only checks them, with the shared settings in `.factory/tsconfig.base.json`. The fixtures server has its own `console/tsconfig.fixtures.json` extending them; `pnpm --dir console build` runs it (`typecheck:fixtures`). The console app keeps its own `tsconfig.json`. The relay imports the runner's `.ts` files (`state`, `yaml`, `blueprint`, `mention`, `activity`, `schemas/parse.ts`, `schemas/state.ts`, `schemas/step.ts`, `schemas/trace.ts`, `schemas/review.ts`, `schemas/factory-event.ts`), so the state shape and the error format are defined once.

The relay's typecheck runs `wrangler types --include-env=false` first. That writes the Workers runtime types to `worker-configuration.d.ts`, which is generated and not committed. The `Env` bindings are hand-written in `src/types/env.ts`; add a binding there when you add one to `wrangler.jsonc`.

- **Erasable syntax only:** no `enum`, `namespace` or parameter properties. Relative imports name the `.ts` file. `tsc` enforces both.
- **No `any`:** no explicit `any` in source or tests. CI greps `.factory/` and `console/` (`fixtures/`, `src/` and `testing/`, the copied data-table blocks and shadcn components included) for `: any`, `as any` and `<any>` (the first line of Checks), comments included, so reword a comment that trips it. Outside data is `unknown` until a schema parses it. A cast (`as`) needs a one-line comment saying why it is safe.
- **Check every boundary with zod:** the event file, `gh api` and relay responses, `claude`'s result line and result block, parsed `factory.yaml` and frontmatter, and the stored task state. In the relay: webhook, runner and `/api` request bodies (after authentication), GitHub, Linear and OAuth responses, cookie payloads, OIDC token claims and the JWKS, and D1 rows (`first`/`all` in `src/db.ts`). Use `parse(schema, data, source)` from `schemas/parse.ts`: it throws a `SchemaError` naming the source and each failing path. Schemas use `z.looseObject`, declare only the fields the code reads, and keep a field optional when the code treats it as optional.
- **Relay errors:** parse a request body with `parseBody` from `src/body.ts`. Its `BodyError` becomes `400` with the error text (`index.ts` for webhooks, `api.ts` for `/api`). Every other `SchemaError` is a bad upstream response: log it and keep the route's existing error response. A cookie or token that doesn't parse reads as signed out, with no detail.
- **Relay data access:** every SQL statement is in `.factory/relay/src/data/`, one module per table group (`activity`, `tasks`, `traces`, `reviews`, `origins`, `uploads`, `installations`, `connections`, `deliveries`), on top of `db.ts`. Each function over a table with a `repo` column takes an `Access` (`src/types/access.ts`) as its first argument and filters with `accessWhere`/`repoWhere` or checks `canSee`/`mustSee` (`data/access.ts`). Access is decided once per request at the entry point: `userAccess` in `api.ts` (`data/user-access.ts`: installed repositories the user can push to, and their Connect Linear workspace), `runAccess` in `runner.ts` (the OIDC token's repository), and `systemAccess` only in `index.ts` (webhooks, the cron), `log.ts` and `data/`. `spans` has no `repo`, so it is only read, written and deleted through its trace; `findings` has none either, and is only read and written through its review. R2 is read or written only after the trace's row was found with the caller's access (`traces.ts`). Deciding access reads no integration table. `data/layout.test.ts` enforces this. `data/old-tables.ts` writes the tables `0009_integrations.sql` replaced, for a rollback; nothing reads them, and it goes with them in a later release.
- **Integrations** (`specs/integrations.md`): Linear, GitHub Issues and the console each implement `Integration` (`src/types/integration.ts`), in `src/integrations/<name>/` or `src/integrations/<name>.ts`. Only the registry (`src/integrations/index.ts`) imports one; everything else asks the registry for it by name, and `schemas/linear.ts` and `types/linear.ts` count as Linear's. `integrations.test.ts` enforces this. An integration's input becomes a `FactoryEvent`, which it hands to `emit`; `factory-events.ts` dispatches it. The runner knows no integration by name: it gets a `factory-event` with the task's `origin` (what the integration is called and can do), and only `legacy.ts` reads the Linear fields and dispatch types from before that. An integration's SQL still goes in `src/data/`, in the shared `connections`, `routes`, `task_origins` and `step_tasks` tables. The console connects a repository through `connections-api.ts`, which knows only `scopes`, `scopeNames` and `accountName`; a repository disconnected from an account gets nothing more posted there. GitHub's App, Actions and pull request code (`github-app.ts`, `config.ts`) is core, not the GitHub integration.
- **Types live in their own files:** schemas for outside data in `schemas/` (`.factory/relay/src/schemas/` for the relay), one file per source, each exporting the schema and `export type X = z.infer<typeof X>`. Internal types (definitions, the relay's `Env`, option bags, the fixtures server's seeded data in `console/fixtures/types/`) go in `types/`. Logic files import them with `import type`, and declare at most small local helper types. The relay's shared test fakes are in `src/testing.ts`.

## Console

`console/` is the web console (Vite, React, Tailwind). Its API is the relay Worker's `/api` routes (`.factory/relay/src/api.ts`). Run it with `pnpm fixtures` and `pnpm dev` in `console/` for seeded data, or see `console/README.md` for the real repo.

### State

Each kind of state has one place:

- **Server data** is in TanStack Query. It never goes in the preferences store or the address. Every request goes through `src/data/`: `client.ts` holds the only `fetch`, the path helpers and `ApiFailure` (a failed request, or an answer that didn't parse), `keys.ts` the query keys, and each resource has one module (`tasks.ts`, `projects.ts`, `integrations.ts`, `activity.ts`, …) with its zod schemas, its `queryOptions` and its mutation hooks, whose `onSuccess` invalidates what the mutation changed. Polled queries spread `POLLED` (every 10 s, paused while the tab is hidden). The route loaders start a page's queries with `prefetchQuery` (`data/prefetch.ts`) without waiting for them. `src/data/layout.test.ts` fails on a `fetch(` or `"/api` path outside `src/data/`.
- **The page** is in the address, through TanStack Router: the routes are code-based, in `src/router.tsx`, and the logic they call is in `src/lib/routes.ts`. Link with the router's `Link` and move with `navigate`; don't build console paths by hand.
- **Filters** (and the Activity view's `live`) are in the address, through nuqs (its `tanstack-router` adapter) and the data-table BYOS store (`src/lib/store/`), so a copied link opens the same view. The trace page's open span, search and "Errors only" are there too, through nuqs alone (`src/lib/trace-search.ts`).
- **Preferences** (column layouts, the filter panel, recent searches, the Live or Refresh every choice, secret marks) are in the zustand store in `src/lib/preferences.ts`, checked with zod on read (`src/lib/schemas/preferences.ts`). Add a new preference there, with its schema; no `localStorage` call goes outside that file.

### shadcn/ui

The console uses shadcn/ui (`console/components.json`).

- **Docs:** read the current docs, not memory. If `ui.shadcn.com` can't be fetched, read the same pages from the source in [`shadcn-ui/ui`](https://github.com/shadcn-ui/ui/tree/main/apps/v4/content/docs) under `apps/v4/content/docs/`, as raw files: `https://raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/content/docs/<path>.mdx`. For example `installation/vite`, `(root)/components-json`, `(root)/theming`, `(root)/tailwind-v4`, `components/radix/sidebar`, `components/radix/chart`, `registry/getting-started` and `changelog/`. `npx shadcn@latest docs <component>` prints a component's docs.
- **Components:** before you build a component or pick one, list what shadcn has: `npx shadcn@latest list @shadcn -t ui -l 100` (in `console/`) lists the UI components, and `npx shadcn@latest list @shadcn -q <word>` searches them. Add one with `npx shadcn@latest add <name>` rather than writing it by hand, and prefer it to a native element (for example `select` over `native-select`, `empty` for empty and not-found states).
- **`cn`:** components import `cn` from the [`cn`](https://github.com/shadcn-ui/cn) package, shadcn's own replacement for `clsx` + `tailwind-merge` (changelog `2026-09-cn`). `src/lib/utils.ts` re-exports it (`export { cn } from "cn"`). Keep it when the CLI adds it; don't revert to `clsx` + `tailwind-merge`. `npx shadcn@latest migrate cn` moves older code over.
