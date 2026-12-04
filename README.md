# Feanor

[![ci](https://github.com/Jopgood/feanor/actions/workflows/ci.yml/badge.svg)](https://github.com/Jopgood/feanor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-18181B.svg)](LICENSE)

![Feanor: a software factory for your repo](.github/assets/feanor.png)

**A software factory for your repo.** File an issue in Linear or GitHub, and headless Claude Code workers on GitHub Actions triage it, write a spec when one is needed, implement it and open a draft pull request. When a stage needs you, it asks where the issue lives, in Linear or on GitHub, and waits for your reply.

This repository runs Feanor on itself: its own issues are built by its own factory.

> **Status:** early and experimental. Expect rough edges, and changes to the blueprint and task state between versions.

## How a task moves

1. A task starts from:
   - mentioning or assigning Feanor on a Linear issue
   - the `factory` label on a GitHub issue, or an `@feanor` comment there (`@factory` works as an alias)
   - an error monitor alert
2. A Linear issue gets a GitHub tracking issue. The conversation stays in Linear; the tracking issue holds only the task state.
3. The runner walks the blueprint in `.factory/factory.yaml`: triage → spec → implement → handoff. Each stage is one headless Claude Code session. It gets its worker prompt, stage prompt and inputs, and replies with `outputs`, `next` and `message`.
4. A spec too big for one pull request lists delivery steps. Once you approve it, the breakdown stage files each step as a Linear sub-issue of the task's issue, each blocked by the one before. Assign a step to Feanor to start it: it runs as its own task, and its pull request closes only that step.
5. A stage that needs you (spec questions, spec approval, an unclear request) posts its message and waits. Your reply resumes that stage. So does a review (Comment or Request changes) you submit on the task's pull request: the factory reads it, pushes fixes to the same branch and says in its handoff how it handled each comment. An empty approval does nothing.
6. The factory opens draft pull requests only. Merging stays with you.

Only comments from repo owners, members and collaborators reach the factory. Issue and payload text is passed to workers as untrusted data.

| Piece        | Where                                                                    |
| ------------ | ------------------------------------------------------------------------ |
| Trigger      | `.github/workflows/factory.yml`                                          |
| Runner       | `.factory/runner/run-stage.mjs`                                          |
| Definition   | `.factory/`: `factory.yaml`, workers, stages, skills, automations         |
| Task state   | One hidden comment on the tracking issue                                 |
| Webhooks     | `.factory/relay/`: a Cloudflare Worker that verifies webhooks and dispatches |
| Linear       | The relay's `/linear-agent` route: agent sessions from mentions and assignments |
| Console      | `console/`: a local web console for tasks, the blueprint, automations and runs |

## Use the hosted Feanor

The hosted control plane needs no token from you except the Claude secret.

1. **Add to Linear.** Install the `feanor` app in your Linear workspace from the control plane's `/install/linear` page. It then shows up in the `@` picker, and you can mention it or assign issues to it.
2. **Install the GitHub App.** Install it on the repositories you want from `/install/github`. It uses short-lived installation tokens, so there is no personal token to create. The App must subscribe to the Installation, Installation repositories and Pull request review events (Pull requests permission); on an existing install, tick Pull request review in the App's settings, or reviews do nothing.
3. **Link a team to a repository.** On the setup page (`/setup`), link a Linear team or project to a repository, then choose "Open a pull request". That adds `.factory/` and `.github/workflows/factory.yml` to the repository from the template. Merge it.
4. **Add the Claude secret.** This is the one secret you own:

```sh
claude setup-token                                # then:
gh secret set CLAUDE_CODE_OAUTH_TOKEN             # or: gh secret set ANTHROPIC_API_KEY
```

Then mention `@feanor` on a Linear issue (or assign it to Feanor) to start a run. Feanor opens draft pull requests only, and the runs use your own GitHub Actions minutes.

`@feanor` is the documented mention. `@factory` still works as an alias.

## Self-hosting

Feanor has one mode: hosted. Run your own control plane when you want your own Linear app and GitHub App, or your own data. It is a Cloudflare Worker with a D1 database, and it serves any number of Linear workspaces and repositories. Comments at the end of `.factory/relay/wrangler.jsonc` list every variable and secret.

**Moving from single mode?** Single mode is gone: personal tokens (`GITHUB_TOKEN`, `LINEAR_API_KEY`), the Linear label poll, the `/linear` webhook and the workflow's schedule no longer exist. Follow these steps instead, then remove the old secrets.

1. **Create the Linear app** (Settings → API → OAuth applications) with `actor=app` and the scopes `read`, `write`, `app:assignable` and `app:mentionable`. Set the redirect URL to `https://<your worker>/install/linear/callback` and the webhook URL to `https://<your worker>/linear-agent`, with Agent session events, OAuth app events (so an uninstall removes the token) and Issues data change events (so a Done or Canceled issue closes its tracking issue).
2. **Create the GitHub App** with Contents, Pull requests and Workflows write, webhook URL `https://<your worker>/github` (Installation, Installation repositories and Pull request review events), and "Request user authorization (OAuth) during installation" on. Set the callback and setup URLs to `https://<your worker>/install/github`. Download the private key and convert it: `openssl pkcs8 -topk8 -nocrypt -in app.pem -out app-pkcs8.pem`.
3. **Create the D1 database and apply the migrations** in `.factory/relay/migrations/`, then bind it as `DB` in `wrangler.jsonc`:

```sh
pnpm install --dir .factory/runner --no-lockfile   # the relay bundles the runner's yaml
cd .factory/relay
npx wrangler d1 create feanor
npx wrangler d1 migrations apply feanor --remote
```

4. **Set the variables and secrets**, then deploy with `npx wrangler deploy`: `GITHUB_APP_SLUG` as a var; `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_AGENT_WEBHOOK_SECRET`, `TOKEN_ENCRYPTION_KEY`, `GITHUB_APP_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` and `GITHUB_APP_PRIVATE_KEY` as secrets with `npx wrangler secret put <NAME>`. `TEMPLATE_REPO` and `TEMPLATE_REF` choose where the installer reads the template from. Optionally `MONITOR_WEBHOOK_SECRET` (a Standard Webhooks `whsec_` secret) enables `/error-monitor`.
5. **Install both apps and link repositories.** Open `https://<your worker>/install/linear` and `https://<your worker>/install/github`, then `https://<your worker>/setup` to link a Linear team or project to a repository and open the template pull request, as in "Use the hosted Feanor".
6. **Connect the repository.** Set the repository variable `FEANOR_RELAY_URL` to your Worker's URL, so runs report back through it. The runner posts to Linear only through the relay: with `FEANOR_RELAY_URL` unset it posts nothing. Add the Claude secret (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`) as above.

The factory pushes and opens pull requests as the Feanor GitHub App, not with the workflow's own token, so no repository setting needs changing: neither "Read and write permissions" nor "Allow GitHub Actions to create and approve pull requests". The runner gets a short-lived installation token for its own repository from the relay (`POST /runner/token`, authenticated by the job's OIDC token) and renews it during long runs. GitHub starts no workflows for work done with a workflow's own token, so this is what makes CI start on factory pull requests without approval. The App needs Contents, Pull requests, Issues and Workflows write. Pull requests and comments show as the App's bot; commits are authored as `feanor[bot]`. If the relay can't be reached, the run falls back to the workflow token and warns.

Work starts only when someone mentions or assigns Feanor in Linear. Workers follow your repository's `AGENTS.md` for which checks to run; add your project's own setup to the Install step in `factory.yml` if it needs more than `pnpm install`.

## Develop

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the checks CI runs. To try the console without any tokens, run `pnpm fixtures` and `pnpm dev` in `console/`.

To dry-run locally, set `FACTORY_DRY_RUN=1`, point `FACTORY_CLAUDE_BIN` at a fake `claude`, and set `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH` and `GITHUB_REPOSITORY`.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and checks, and [SECURITY.md](SECURITY.md) to report a vulnerability privately. Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Feanor is released under the [MIT License](LICENSE). The stage, worker and skill prompts started from Warp's MIT-licensed examples, and the license keeps their credit.

The name "Feanor" and any logo identify this project and are not covered by the license: forks are welcome, but please give them a different name.
