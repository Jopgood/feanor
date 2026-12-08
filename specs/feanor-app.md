# Feanor as an installable app: Linear agent and GitHub App (JOP-37)

## Summary
JOP-37 started as "`@factory` clashes with Linear's `@` picker". The root cause is bigger: Feanor is not a real participant in Linear or GitHub. It is a label, a text match, a polling loop and a personal token that every developer wires up by hand. This spec redesigns that edge. Feanor becomes one installable app: a native Linear agent named `feanor` (mention it, assign to it, converse with it in an agent session) plus a GitHub App (no personal token). One hosted control plane serves many workspaces and repositories, and a developer installs it with two clicks instead of a setup guide. The same code still runs as a single-tenant self-hosted deployment. Execution stays in the developer's own GitHub Actions.

## Behavior
Linear:
1. `feanor` is a Linear app user. Typing `@fe` in a comment shows it in the picker; picking it inserts a real mention and typing continues normally.
2. Mentioning `feanor`, or delegating (assigning) an issue to it, creates a Linear agent session. Feanor posts a first activity within 10 seconds, so Linear never shows it as unresponsive.
3. The first session on an issue starts a run (same blueprint: triage, spec, implement, handoff). The `factory` label still starts a run and is equivalent to delegating.
4. Stage messages go to the session. A stage that needs the requester posts an `elicitation` activity and waits. Terminal results post a `response` activity (with PR links). Failures post an `error` activity.
5. A reply inside the session (`prompted` event) is forwarded to the waiting stage or, if the run finished, starts a follow-up. No `@` is needed inside a session.
6. A comment that mentions `feanor` on an issue with an existing run is forwarded as a follow-up, as `@factory` is today.
7. Only workspace members (no guests) can steer a run. Feanor's own activities never trigger it. Each event is handled once (idempotent on the Linear event/delivery id).
8. Plain-text `@factory` and `@feanor` keep working during a transition, through the same `isMention` function (see design).

GitHub:
9. Feanor is a GitHub App. Installing it on a repository is all the access it needs: it dispatches runs with short-lived installation tokens. No `GITHUB_TOKEN` PAT lives in the Worker.
10. Repository events (the `factory` label, `@feanor` comments) work as today.

Install and setup:
11. "Add to Linear" (OAuth, `actor=app`) installs the agent in a workspace. "Install GitHub App" connects repositories. A setup page links a Linear team/project to a repository, and writes nothing else to the repo except a small PR adding `.factory/` and `factory.yml` from a template.
12. A repository's `.factory/` directory stays the source of truth for the blueprint and prompts. The control plane stores only the link and credentials.
13. The runner reports back (messages, state) to the control plane over HTTPS with the Actions OIDC token, which the control plane verifies against GitHub's JWKS and maps to a repository. Repos no longer hold a Linear key.
14. Revoking is clean: uninstalling the Linear app or the GitHub App deletes the stored token and link for that scope.

Reliability and safety:
15. Webhooks are verified (Linear signature and timestamp; GitHub `X-Hub-Signature-256`) and unverified requests get 401 with no side effects.
16. Polling remains only as a slow backstop for missed webhooks, not the main path.
17. Self-hosting: there is one mode, hosted. Anyone can run their own Worker, D1 database, Linear app and GitHub App (README, "Self-hosting"). Single mode (env-var credentials, one repository) was removed; see `specs/retire-single-mode.md`.

## Technical design
- **Control plane (`.factory/relay`, Cloudflare Worker):** grows from a webhook relay into the control plane. Routes: `POST /linear-agent` (AgentSessionEvent `created`/`prompted`; Issue `update` to Done or Canceled closes the tracking issue), `POST /github` (App webhooks: installation, installation_repositories, pull_request_review → `github-review`), `GET /install/linear` and `/install/github` (OAuth/install callbacks), `GET /setup` (link team/project to repo), `POST /runner/*` (OIDC-authenticated: `message`, `activity`, `state`, `sub-issues`, and `GET attachment`). `/error-monitor` and `/api` keep working. The `/linear` webhook and the label poll were removed.
- **Storage (Cloudflare D1):** `workspaces` (Linear org id, encrypted app token and refresh token), `installations` (GitHub installation id, repos), `links` (Linear team/project → repo), `sessions` (Linear issue id ↔ tracking issue number ↔ agent session id), `events` (delivery id, for idempotency). Tokens are encrypted with a Worker secret. No issue or comment content is persisted.
- **`agentConfig(env, workspace)` and `githubAuth(env, repo)`:** the only places that read credentials. `single` mode reads env; `hosted` mode reads D1 and mints installation tokens (JWT from the App private key).
- **Mention logic:** `isMention(body, cfg)` is the single function that knows what a mention is: plain `@feanor` or `@factory` (`AGENT_NAMES` list, one place), or a Linear mention link to the app user id from config. Used by the runner (`run-stage.mjs`) and the GitHub path. Slack later adds its own pattern here and a `/slack` route.
- **Delivery to the runner:** `repository_dispatch` carries `{issue, session, event}`. The control plane does the filtering (guests, own comments). The label poll and `linear-intake.mjs` were removed; step sub-issues are created through the relay's `POST /runner/sub-issues` (Actions OIDC, workspace app token); the repository holds no Linear credential.
- **Runner output:** `run-stage.mjs` posts stage `message` to the control plane (`/runner/message`) when `FEANOR_RELAY_URL` is set; with it unset (single mode) it posts to Linear directly as today. The workflow gains `permissions: id-token: write`.
- **Agent activity mapping:** `message` with `next: wait` → `elicitation` (with the result's `options`, if any, as a `select` signal whose picked option comes back as an ordinary `prompted` reply); final handoff → `response`; stage start → `thought`/`action` (short, so session UI shows progress); error → `error`.
- **Installer:** a template repo/PR generator for `.factory/` and `factory.yml`, plus a one-time instruction for the one secret the developer still owns (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`).
- **Docs:** README split into "Use the hosted Feanor" (install, 2 clicks plus the Claude secret) and "Self-host" (Linear app, GitHub App, Worker, D1 steps).
- **Delivery order (each step shippable and tested, one PR each):** 1) `agentConfig`/`githubAuth` seams, `isMention`, D1 schema, single mode intact; 2) Linear app install + agent session intake and activities; 3) GitHub App install and installation-token dispatch; 4) runner OIDC reporting; 5) setup page and template installer; 6) README and removal of the personal-token path from the default docs.

## Decisions
- **Native Linear agent vs a text keyword.** Agent: it fixes the `@` picker, adds assign/delegate, session UI, and carries to Slack and other tools. (Requester's choice.)
- **Name `feanor` vs `factory`.** `feanor`: matches the project and avoids the company Factory. `@factory` stays as an alias. The `factory` label and `.factory/` directory are not renamed.
- **One shared hosted app vs per-developer apps.** Shared: requester's goal is easy setup, and per-developer apps are the main friction. Self-host stays possible with the same code.
- **Interim quick fix first vs the full design.** Full design (requester's direction). Steps above ship incrementally but all aim at one end state, with no throwaway mention-only version.
- **Execution location.** Developer's GitHub Actions: no hosted compute to pay for or secure, code and Claude credential stay with the developer. Hosted runners are a later option.
- **GitHub App vs fine-grained PAT.** App: short-lived scoped tokens, per-repo install, no secret to paste.
- **Runner to Linear: OIDC to the control plane vs a Linear key in every repo.** OIDC: repo holds no Linear credential, and the control plane can map output to the right agent session.
- **Webhook-first vs polling.** Webhook-first: the agent-session protocol needs a reply within seconds, which polling cannot give. Polling stays as a backstop.
- **Storage: D1 vs KV.** D1: relational links and sessions, and idempotency checks. KV is eventually consistent and awkward for this.
- **Where config lives.** In the repo (`.factory/`), so the blueprint is reviewed like code. The control plane stores only links and credentials.

## Assumptions
- Feanor is both assignable and mentionable (`app:assignable`, `app:mentionable`). (Question for requester.)
- Someone operates the hosted control plane: the project maintainer on their Cloudflare account. (Question for requester.)
- Hosted instance stores credentials and mappings only, not issue content.
- Linear app tokens for `actor=app` can be obtained through the install flow and refreshed. I could not verify Linear's exact token lifetime or payload shapes (mention link form, `AgentSessionEvent` fields) from here: the builder must capture real payloads first and adjust matchers and tests.
- GitHub Actions OIDC tokens (`id-token: write`) are available on the developer's repos and verifiable against `https://token.actions.githubusercontent.com`.
- One Linear workspace can link several team/project pairs to several repos; one team/project links to one repo.
- Existing single-tenant deployments (this repo) migrate by switching to hosted mode when ready, not forced.

## Out of scope
- Hosted runners or billing for Claude usage.
- Slack, Jira or other tool integrations (only the `isMention` seam and route layout).
- A web dashboard beyond the setup page (the existing console is separate).
- Renaming the `factory` label, `.factory/` or workflow names.
- Multi-region, SLAs or paid plans for the hosted instance.
- Migrating other repos' history.

## Validation
- Unit (`node --test .factory/runner/*.test.mjs`): `isMention` matches plain `@feanor`/`@factory` and the Linear mention link, not `@factoryx`, `email@factory`, other users' links. Config seams return env values in single mode.
- Unit (`node --test .factory/relay/src/*.test.js`): `/linear-agent` and `/github` reject bad signatures (401); a valid `created` event posts the first activity and dispatches once; a repeated delivery id does nothing; guests and Feanor's own activities are ignored; `/runner/*` rejects missing, expired or wrong-repo OIDC tokens; uninstall deletes tokens and links; D1 migrations apply on an empty database.
- Integration (staging Worker and a test Linear workspace plus test repo): install both apps, link, then (a) `@fe` picker shows `feanor`, (b) mention starts a run and the session shows activity within 10 s, (c) a spec question appears as an elicitation and a reply in the session resumes the stage, (d) delegating an issue starts a run, (e) uninstalling removes access. Recorded as a screen recording on the pull request.
- Existing checks from AGENTS.md all pass.
