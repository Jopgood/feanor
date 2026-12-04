# Retire single mode

## Summary
Feanor keeps one mode: hosted. Single mode (`FEANOR_MODE=single`, personal tokens, one `GITHUB_REPO`) and the `factory` label path are removed, so there is one credential path to maintain and test. Attachments and the console must keep working in hosted mode first. This is a breaking change for anyone self-hosting in single mode. Part of JOP-50.

## Behavior
1. **Attachments.** `GET /runner/attachment?url=<Linear upload URL>` on the relay, authenticated by the run's OIDC token like other `/runner/*` routes.
   - Only `https://uploads.linear.app/` URLs are fetched; anything else returns 400.
   - The run's repository must be linked to a Linear workspace (`links`); otherwise 403.
   - The relay fetches with that workspace's app token and streams the bytes back with the upstream content type.
   - Files over 25 MB return 413. The limit is new; the runner has none today.
   - The runner's `fetchLinearUploads` calls this route and no longer reads `LINEAR_API_KEY`. A failed download is a warning, as now.
2. **Console in hosted mode.** `/api` takes `?repo=owner/name`, checked against `links`; unlinked repos return 404.
   - With no `repo`, it uses `GITHUB_REPO` if set (local dev), otherwise the first linked repository.
   - GitHub calls use installation tokens via `githubAuth`.
   - Still localhost-only, with no new login. Dispatches from the console use `CONSOLE_USER` as the actor, from `.dev.vars`.
3. **Single mode removed.**
   - No `mode()` switch; `agentConfig` and `githubAuth` have only the hosted branch.
   - `/runner/*` is always served.
   - The runner posts to Linear only through the relay. With `FEANOR_RELAY_URL` unset it does not post.
   - Personal-token code in `linear-intake.mjs` is removed.
4. **Label path removed.** Gone: the `factory` label poll, the `linear-poll` dispatch, the workflow `schedule`, the `linear-issues` automation and the relay's `/linear` webhook. Work starts only by mentioning or assigning Feanor. This settles JOP-56.
5. **Docs and tests.** Single-mode tests and README's "Single-tenant (personal tokens)" section are removed. README gains a short "Self-hosting" section for hosted mode (own Worker, D1, GitHub App, `/setup` links, `FEANOR_RELAY_URL`). `specs/feanor-app.md` and `specs/feanor-console.md` are updated to match.
6. **Breaking-change PR.** The removal PR says it is breaking and links the Self-hosting section.

## Technical design
- `.factory/relay/src/runner.js`: add the attachment route (OIDC check, URL allow-list, link lookup, size-capped streaming).
- `.factory/runner/run-stage.mjs`: `fetchLinearUploads` goes through the relay; drop direct Linear calls and `LINEAR_API_KEY`.
- `.factory/relay/src/api.js`: replace `GITHUB_REPO` reads (~`api.js:163-345`) with a per-request repo resolver plus installation token.
- `.factory/relay/src/config.js`, `index.js`: remove `mode()` and the single-mode branches; remove the `/linear` route.
- `.factory/linear-intake.mjs`, `.github/workflows/factory.yml`: remove the poll, dispatch and `schedule`.
- Relay tests (six files) lose single-mode cases; add attachment and console-repo tests.
- `console/`: fixtures and README updated; fixtures need no relay.

## Decisions
- **Console scope:** one repository per request (default), over listing all now. JOP-51 owns the picker and all-repositories view.
- **Console auth:** localhost-only over real login. `workers.dev` would otherwise expose installation tokens. Real auth goes to JOP-51 or a later issue.
- **Attachment response:** stream bytes over returning a signed URL, which would leak token reach into logs.
- **Split:** three PRs over one, so the non-breaking parts ship and verify first.
- **Local real-data run:** `wrangler dev` with local D1 and App secrets. No token-only shortcut, since that is a second credential path.

## Assumptions
- All of the above were proposed defaults and the requester accepted them.
- The 25 MB cap is new, not inherited.
- "First linked repository" means lowest `links` row id.
- A dedicated hosted docs site for Feanor is wanted later, so README stays short and the Self-hosting section is written to move into it.

## Out of scope
- Multi-repository console UI (JOP-51) and console login.
- Deleting `feanor-relay`, removing `LINEAR_API_KEY` from `feanor` and `marky`, and removing `FACTORY_GH_TOKEN` (manual, after step 3; the factory no longer uses it).
- Building the docs site.

## Validation
- Relay tests: attachment route (bad host 400, unlinked 403, oversize 413, success streams; missing or invalid OIDC rejected).
- Runner tests: `fetchLinearUploads` uses the relay, no `LINEAR_API_KEY`.
- Relay tests: `/api` resolves `?repo`, the fallback, and 404 for unlinked repos.
- `grep -rE "FEANOR_MODE|linear-poll|factory label"` finds nothing live after step 3.
- AGENTS.md checks pass: runner tests, relay tests, `pnpm --dir console build` and `test`.
- Manual: a Linear mention with an image attachment on a repo with no `LINEAR_API_KEY`.

## Delivery
1. **Attachments through the relay.** Route plus runner change. Non-breaking; `LINEAR_API_KEY` stays as a fallback until step 3.
2. **Console in hosted mode.** `/api` with per-request repo and installation tokens, with tests.
3. **Remove single mode.** The `mode` switch, env-var branches, runner direct posting, label path, single-mode tests and README section; adds Self-hosting docs and the fallback removal from step 1. Breaking.
