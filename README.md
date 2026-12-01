# Feanor

[![ci](https://github.com/Jopgood/feanor/actions/workflows/ci.yml/badge.svg)](https://github.com/Jopgood/feanor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-18181B.svg)](LICENSE)

![Feanor: a software factory for your repo](.github/assets/feanor.png)

**A software factory for your repo.** File an issue in Linear or GitHub, and headless Claude Code workers on GitHub Actions triage it, write a spec when one is needed, implement it and open a draft pull request. When a stage needs you, it asks where the issue lives, in Linear or on GitHub, and waits for your reply.

This repository runs Feanor on itself: its own issues are built by its own factory.

> **Status:** early and experimental. Expect rough edges, and changes to the blueprint and task state between versions.

## How a task moves

1. A task starts from:
   - the `factory` label on a GitHub issue, or on a Linear issue in the configured project
   - an `@feanor` comment (`@factory` works as an alias)
   - an error monitor alert
2. A Linear issue gets a GitHub tracking issue, moves to In Progress and loses the label, so adding the label again starts a new run. The conversation stays in Linear; the tracking issue holds only the task state.
3. The runner walks the blueprint in `.factory/factory.yaml`: triage → spec → implement → handoff. Each stage is one headless Claude Code session. It gets its worker prompt, stage prompt and inputs, and replies with `outputs`, `next` and `message`.
4. A spec too big for one pull request lists delivery steps. Once you approve it, the breakdown stage files each step as a Linear sub-issue of the task's issue, each blocked by the one before. Label a step `factory` to start it: it runs as its own task, and its pull request closes only that step.
5. A stage that needs you (spec questions, spec approval, an unclear request) posts its message and waits. Your reply resumes that stage.
6. The factory opens draft pull requests only. Merging stays with you.

Only comments from repo owners, members and collaborators reach the factory. Issue and payload text is passed to workers as untrusted data.

| Piece        | Where                                                                    |
| ------------ | ------------------------------------------------------------------------ |
| Trigger      | `.github/workflows/factory.yml`                                          |
| Runner       | `.factory/runner/run-stage.mjs`                                          |
| Definition   | `.factory/`: `factory.yaml`, workers, stages, skills, automations         |
| Task state   | One hidden comment on the tracking issue                                 |
| Webhooks     | `.factory/relay/`: a Cloudflare Worker that verifies webhooks and dispatches |
| Linear       | `.factory/runner/linear-intake.mjs`, run by the relay (webhook and cron) |
| Console      | `console/`: a local web console for tasks, the blueprint, automations and runs |

## Use the hosted Feanor

The hosted control plane needs no token from you except the Claude secret.

1. **Add to Linear.** Install the `feanor` app in your Linear workspace from the control plane's `/install/linear` page. It then shows up in the `@` picker, and you can mention it or assign issues to it.
2. **Install the GitHub App.** Install it on the repositories you want from `/install/github`. It uses short-lived installation tokens, so there is no personal token to create.
3. **Link a team to a repository.** On the setup page (`/setup`), link a Linear team or project to a repository, then choose "Open a pull request". That adds `.factory/` and `.github/workflows/factory.yml` to the repository from the template. Merge it.
4. **Add the Claude secret.** This is the one secret you own:

```sh
claude setup-token                                # then:
gh secret set CLAUDE_CODE_OAUTH_TOKEN             # or: gh secret set ANTHROPIC_API_KEY
```

Then mention `@feanor` on a Linear issue (or assign it to Feanor) to start a run. Feanor opens draft pull requests only, and the runs use your own GitHub Actions minutes.

`@feanor` is the documented mention. `@factory` still works as an alias, and so does the `factory` label.

## Self-host

Run your own control plane when you want your own Linear app and GitHub App, or a single-tenant deployment like this repository's. The same Worker runs in two modes: `single` (the default, one workspace and one repository, credentials from the environment) and `hosted` (`FEANOR_MODE=hosted`, many workspaces and repositories, credentials in D1). Comments at the end of `.factory/relay/wrangler.jsonc` list every variable and secret.

### Single-tenant (personal tokens)

1. Copy `.factory/` and `.github/workflows/factory.yml` into your repository.
2. Point it at your project:
   - `.factory/factory.yaml`: `repositories`
   - `.factory/automations/github-issues/automation.md`: `repos`
   - `.factory/automations/linear-issues/automation.md`: `teams` (the Linear team key) and `projects`
   - `.factory/relay/wrangler.jsonc`: `GITHUB_REPO`
3. Add your project's own setup to the Install step in `factory.yml` if it needs more than `pnpm install`. Workers follow your repository's `AGENTS.md` for which checks to run.
4. Set the secrets and permissions:

```sh
claude setup-token                                # then:
gh secret set CLAUDE_CODE_OAUTH_TOKEN             # or: gh secret set ANTHROPIC_API_KEY
gh secret set LINEAR_API_KEY                      # Linear → Settings → Security & access → Personal API keys
gh label create factory --color 5319e7 --description "Send to the factory"
gh api -X PUT repos/OWNER/REPO/actions/permissions/workflow \
  -f default_workflow_permissions=write -F can_approve_pull_request_reviews=false
```

Also turn on "Allow GitHub Actions to create and approve pull requests" under Settings → Actions. On a public repository, CI runs on factory pull requests wait for a maintainer to approve them, and the default token can't push changes to `.github/workflows/`. The implement stage starts CI itself with `workflow_dispatch`, which isn't held. To remove both limits, add a fine-grained token as `FACTORY_GH_TOKEN`, with Contents and Workflows read and write on the repository. The factory uses it only for `git push`; comments and pull requests stay on the bot token, so the factory never takes its own comments for a person's.

### Relay (recommended, for Linear pickup)

```sh
pnpm install --dir .factory/runner --no-lockfile   # the relay bundles the runner's yaml
cd .factory/relay && npx wrangler deploy
npx wrangler secret put GITHUB_TOKEN            # fine-grained token for your repo: Contents read and write
npx wrangler secret put LINEAR_WEBHOOK_SECRET   # from the Linear webhook below
npx wrangler secret put MONITOR_WEBHOOK_SECRET  # optional: a Standard Webhooks whsec_ secret for /error-monitor
```

In Linear, add a webhook (Settings → API → Webhooks) for `https://<your relay>/linear`, with Issues and Comments, for pickup within seconds. The relay also polls every 10 minutes (`triggers.crons` in `wrangler.jsonc`) to catch missed webhooks. Without the relay, only the workflow's own cron polls, and GitHub runs scheduled workflows late or not at all, so replies can wait until you run the workflow by hand.

### Your own Linear app and GitHub App (hosted mode)

To run the full app for several workspaces or repositories:

1. **Create the Linear app** (Settings → API → OAuth applications) with `actor=app` and the scopes `read`, `write`, `app:assignable` and `app:mentionable`. Set the redirect URL to `https://<your worker>/install/linear/callback` and the webhook URL to `https://<your worker>/linear-agent`, with Agent session events and OAuth app events (so an uninstall removes the token).
2. **Create the GitHub App** with Contents, Pull requests and Workflows write, webhook URL `https://<your worker>/github` (Installation and Installation repositories events), and "Request user authorization (OAuth) during installation" on. Set the callback and setup URLs to `https://<your worker>/install/github`. Download the private key and convert it: `openssl pkcs8 -topk8 -nocrypt -in app.pem -out app-pkcs8.pem`.
3. **Create the D1 database and apply the migrations** in `.factory/relay/migrations/`, then bind it as `DB` in `wrangler.jsonc`:

```sh
cd .factory/relay
npx wrangler d1 create feanor
npx wrangler d1 migrations apply feanor --remote
```

4. **Set the variables and secrets**, then deploy: `FEANOR_MODE=hosted` and `GITHUB_APP_SLUG` as vars; `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_AGENT_WEBHOOK_SECRET`, `TOKEN_ENCRYPTION_KEY`, `GITHUB_APP_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` and `GITHUB_APP_PRIVATE_KEY` with `npx wrangler secret put <NAME>`. `TEMPLATE_REPO` and `TEMPLATE_REF` choose where the installer reads the template from. Hosted mode needs no `GITHUB_TOKEN`.
5. Install both apps and use the setup page, as in "Use the hosted Feanor". Set the repository variable `FEANOR_RELAY_URL` to your Worker's URL so runs report back through it.

## Develop

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the checks CI runs. To try the console without any tokens, run `pnpm fixtures` and `pnpm dev` in `console/`.

To dry-run locally, set `FACTORY_DRY_RUN=1`, point `FACTORY_CLAUDE_BIN` at a fake `claude`, and set `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH` and `GITHUB_REPOSITORY`.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and checks, and [SECURITY.md](SECURITY.md) to report a vulnerability privately. Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Feanor is released under the [MIT License](LICENSE). The stage, worker and skill prompts started from Warp's MIT-licensed examples, and the license keeps their credit.

The name "Feanor" and any logo identify this project and are not covered by the license: forks are welcome, but please give them a different name.
