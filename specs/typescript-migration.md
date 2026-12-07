# Migrate Feanor to strict TypeScript, with runtime-checked boundaries

## Summary
The console is already strict TypeScript. The runner (`.factory/runner/*.mjs`), the relay Worker (`.factory/relay/src/*.js`) and two scripts (`.factory/migrate.mjs`, `console/fixtures/server.mjs`) are about 5,800 lines of JavaScript, tests included. This change renames them to `.ts`, type-checks them strictly in CI, and validates every piece of outside data (GitHub, Linear and webhook payloads, the `claude` output, parsed YAML, stored state, cookies and tokens) at runtime with zod. Types for that data come from the schemas, so the compile-time type and the runtime check can't drift. A bad payload then fails at the boundary with an error that names the source and the field, instead of failing later as `undefined`. That makes failures easier to trace for people and agents, and shows the next person making an edit what shape the data has. Types and schemas live in their own files so the logic files don't grow.

## Behavior
1. Every source, test and script file in the runner, relay and scripts is `.ts`. No `.js` or `.mjs` remains outside `node_modules` and `console/dist`, except config files that must be JavaScript.
2. The `.ts` files run directly on Node 22 by type stripping, with no build step and no `dist/`. `factory.yml` runs `node "$FEANOR_DIR/.factory/runner/run-stage.ts"` in both jobs. Wrangler deploys `src/index.ts`.
3. `tsc --noEmit` passes for the runner, the relay and the scripts with the shared strict settings (see Technical design). CI runs it on every pull request, and a type error fails CI.
4. The code uses only erasable TypeScript syntax (no `enum`, `namespace` or parameter properties). Relative imports name the `.ts` file. `tsc` enforces both.
5. No explicit `any` in source or tests. Outside data is `unknown` until a schema parses it. Casts (`as`) need a one-line comment saying why the cast is safe.
6. Each boundary parses its data with a zod schema before use:
   - **Runner:** the GitHub event file (`GITHUB_EVENT_PATH`), `gh api` responses (comments, pulls, reviews, sub-issues), GitHub App token responses, the Linear API responses in `report`, the state block in the tracking comment (`state.ts`), `claude`'s stream-json result line, the worker's final ```json result block, and parsed `factory.yaml`.
   - **Relay:** the GitHub App, Linear agent, runner, sub-issue and error-monitor webhook bodies (parsed after the signature check), `/api` request bodies, GitHub, Linear and OAuth responses, the session and setup cookie payloads, the runner OIDC token claims and JWKS, and D1 rows.
7. Schemas declare only the fields the code reads. Objects allow unknown keys and keep them (`z.looseObject`), so a payload that gains a field keeps working, and code that forwards a whole payload (for example error-monitor dispatch) forwards it unchanged. A field the code already treats as optional (`?.`, `??`, defaults) stays optional in the schema, so a payload accepted today is still accepted.
8. When parsing fails, the error names the source and every failing path, for example `GitHub issue comment: body: expected string, received undefined` (from `z.prettifyError`):
   - **Runner:** the stage fails with that error in the log and the stage report, as an uncaught error does today. Two exceptions keep today's behavior: a final ```json block that is invalid JSON, or that doesn't match the result schema, gives `null` (the stage waits on a human, as now), but the log now says which field was wrong. A tracking comment with no or unparseable state still reads as "no state".
   - **Relay:** a webhook or `/api` body that fails gives `400` with the error text in the body (after authentication; an unauthenticated request still gets `401` and no detail). A bad upstream response (GitHub, Linear, OAuth) is logged with the error text and gives the route's existing error response (for `/api`, the `500` "Unexpected error"). A bad cookie reads as signed out, as an unparseable one does today.
9. Apart from 7 and 8, behavior is unchanged: same routes, outputs, comments, state format and workflow inputs. Every existing test still passes after conversion. Its assertions change only where an error message gains detail.
10. Types live in dedicated files, not in logic files:
    - Schemas for outside data in `schemas/` folders, one file per source. Each exports the schema and its inferred type (`export type X = z.infer<typeof X>`).
    - Internal types that aren't parsed from outside (stage definitions, the `Env` bindings, function option bags, test fakes) in `types/` folders.
    - Logic files import types with `import type`. A logic file declares at most small local helper types.
11. `AGENTS.md`, `CONTRIBUTING.md`, `README.md` and `console/README.md` show the new commands and paths, and `AGENTS.md` states the rules in 4, 5, 6 and 10.

## Technical design
- **Shared settings:** `.factory/tsconfig.base.json`, extended by `.factory/runner/tsconfig.json`, `.factory/relay/tsconfig.json` and a scripts tsconfig (below):
  `strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noImplicitOverride`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `noEmit`, `isolatedModules`, `skipLibCheck`, `target` ES2023, `module`/`moduleResolution` `nodenext` (runner, scripts) and `bundler` (relay). Not `exactOptionalPropertyTypes`.
- **Packages:**
  - `.factory/runner/package.json`: add `zod` (dependency), `typescript@^7` and `@types/node@^22` (devDependencies), and a `typecheck` script (`tsc -p .`). `factory.yml` installs the runner with `--prod`, so callers don't download TypeScript.
  - New `.factory/relay/package.json`: `zod` (dependency), `typescript@^7`, `@cloudflare/workers-types` (or `wrangler types` output, whichever the current Wrangler docs recommend) and `@types/node@^22` for the `node:crypto` imports, plus a `typecheck` script. `wrangler.jsonc` `main` becomes `src/index.ts`.
  - Lockfiles follow the existing convention for each folder (the runner installs with `--no-lockfile`).
- **Runner layout:** `.factory/runner/{run-stage,state,yaml,mention,activity,report,app-token,sub-issues}.ts`, tests as `*.test.ts`. `schemas/` (for example `github.ts`, `linear.ts`, `claude.ts` for the stream-json line and the result block, `state.ts`, `blueprint.ts` for `factory.yaml`) and `types/` (for example `stage.ts`). A small `schemas/parse.ts` helper, `parse(schema, data, source)`, throws a `SchemaError` whose message is `${source}: ${z.prettifyError(error)}`. Everything calls this helper, so errors read the same everywhere.
- **Relay layout:** `.factory/relay/src/*.ts`, tests as `*.test.ts`. `src/schemas/` (`github-webhooks.ts`, `linear.ts`, `runner-token.ts`, `api.ts` for `/api` bodies, `cookies.ts`, `d1.ts`) and `src/types/env.ts` (the `Env` bindings from `wrangler.jsonc`). It imports `../../runner/{yaml,state,mention,activity}.ts` and the runner's `schemas/state.ts`, so the state shape is defined once. `index.ts` maps `SchemaError` to the responses in Behavior 8.
- **Scripts:** `.factory/migrate.ts` (checked by the runner's tsconfig, `include` covering `../migrate.ts`). `console/fixtures/server.ts`, checked by a new `console/tsconfig.fixtures.json` that extends the shared base, run by `pnpm fixtures` (`node fixtures/server.ts`) and type-checked by `pnpm --dir console build`. The console's own `tsconfig.json` is unchanged.
- **CI and `AGENTS.md` checks:** install the relay (`pnpm install --dir .factory/relay`), run `pnpm --dir .factory/runner typecheck` and `pnpm --dir .factory/relay typecheck`, and change the test globs to `*.test.ts`.
- **Docs to read before building:** TypeScript 7 release notes (the native compiler's flag support for `erasableSyntaxOnly` and `allowImportingTsExtensions`), Node 22 "Modules: TypeScript" (type stripping limits), zod 4 docs (`looseObject`, `prettifyError`, `zod/mini` bundle size), and Wrangler's TypeScript and `wrangler types` docs. Versions seen on 2026-12-07: typescript 7.0.2, zod 4.6.7, wrangler 4.171.0, Node 22.23.5 on the runners.

## Decisions
- **Rename to `.ts` vs JSDoc vs compiling to `dist/`.** Rename (requester accepted the default). Real TypeScript with no build step, the same way the console's tests already run. JSDoc is wordier and isn't really a migration. `dist/` adds a build to the reusable workflow and output to keep in sync with the source.
- **Tests converted too.** Requester accepted the default. Fakes and helpers get checked against the same types as the code.
- **Strictness: `strict` plus `noUncheckedIndexedAccess`, without `exactOptionalPropertyTypes`.** Requester accepted the default. Unchecked lookups are common in the runner. Exact optionals cause a lot of churn for little gain.
- **Runtime validation: yes, with zod.** The requester asked for types "both for compile and runtime". zod 4 over valibot or hand-written guards: one schema gives both the type and the check, it's the library people and AI agents know best, and `prettifyError` gives readable paths. valibot's smaller bundle doesn't matter for this Worker. Hand-written guards would duplicate every type.
- **Loose, minimal schemas.** Validating only the fields we read, and keeping unknown keys, catches real breakage without turning harmless upstream additions into outages.
- **Caller paths.** Callers pinned to `@v1` keep working: the workflow and the runner ship together at the same tag. The new path only takes effect when the tag moves.
- **Three delivery steps.** About 5,800 lines is too much to review in one pull request. The runner goes first because the relay imports it.

## Assumptions
- No one calls `run-stage.mjs` or `migrate.mjs` by path outside `factory.yml` and the docs, so a new major tag isn't needed. The change ships under the next `v1.x` tag. The requester didn't answer the caller question directly.
- The behavior changes in Behavior 7 and 8 (clearer errors, `400` for bad bodies) are wanted, since runtime checks were requested. Anything else found along the way is filed separately, not fixed here.
- No lint (`typescript-eslint`) in this change. The "no explicit `any`" rule is checked by `tsc` where it can be, and by a CI `grep` for `: any`, `as any` and `<any>` in `.factory/` source.
- The console's own `tsconfig.json` doesn't move to the shared settings. Only its fixtures server is converted.
- Adding `zod` as a runtime dependency of the runner, installed in every caller repository, is acceptable.

## Out of scope
- Refactoring, renaming functions, or changing behavior beyond Behavior 7 and 8.
- Moving the console onto the shared settings or adding `noUncheckedIndexedAccess` to it.
- Lint, formatting changes, and a compiled `dist/`.
- Typed Linear or GitHub SDKs or generated API types. Schemas are hand-written for the fields we read.
- Moving tags. Tagging the release is a separate, manual step.

## Validation
- **1, 4:** `find .factory console/fixtures -name '*.js' -o -name '*.mjs' | grep -v node_modules` prints nothing. `tsc` fails on a deliberate `enum` (checked once by hand, noted in the pull request).
- **2:** `node .factory/runner/run-stage.ts` starts in CI's workflow test (`workflow.test.ts` asserts the new path in both `factory.yml` jobs). `npx wrangler deploy --dry-run` in `.factory/relay` bundles `src/index.ts`.
- **3:** the two `typecheck` scripts and `pnpm --dir console build` pass in CI, and a deliberate type error fails them (noted in the pull request).
- **5:** the CI `grep` for explicit `any` passes.
- **6, 7, 8:** unit tests for each schema file: a recorded real payload passes, an extra field is kept, a missing optional field passes, and a wrong type throws a `SchemaError` whose message names the source and path. Relay route tests: a bad webhook body gives `400` with the path in the body, and an unsigned one still gives `401`. Runner tests: a result block missing `next` gives `null` and logs the field. Real payloads come from the existing test fixtures, plus one each recorded from a live GitHub event and a Linear webhook.
- **9:** every existing test passes after conversion: `node --test .factory/runner/*.test.ts`, `node --test .factory/relay/src/*.test.ts`, `pnpm --dir console test`. After step 1, the factory runs a real stage on this repository from the branch.
- **10, 11:** review. The pull request lists the `schemas/` and `types/` files.

## Delivery
1. **Shared settings and the runner.** `.factory/tsconfig.base.json`; the runner converted to `.ts` (source and tests) with its `schemas/`, `types/` and `parse` helper; `migrate.ts`; `factory.yml` paths and `--prod` install; CI typecheck and test globs for the runner; `AGENTS.md` and `CONTRIBUTING.md` for the runner. The relay keeps its `.js` files and imports the runner's `.ts` files (wrangler and Node both accept that). Verified by CI and one real stage run from the branch.
2. **Relay.** `.factory/relay/package.json` and `tsconfig.json`; `src/*.ts` and tests; `src/schemas/`, `src/types/env.ts`; `SchemaError` responses; `wrangler.jsonc` `main`; CI relay install, typecheck and test glob; the relay's deploy notes in `README.md`. Verified by CI and `wrangler deploy --dry-run`, then a deploy and one Linear and one GitHub webhook received without errors.
3. **Fixtures server, the `any` check and docs.** `console/fixtures/server.ts` and `tsconfig.fixtures.json`; the CI `grep` for `any`; the rest of `AGENTS.md`, `README.md` and `console/README.md`; the Behavior 1 check that no JavaScript remains. Verified by CI and `pnpm fixtures` + `pnpm dev` serving the console.
