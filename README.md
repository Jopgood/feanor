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
3. The runner walks the blueprint: by default the `pipeline` preset, triage → spec → implement → review → handoff (see [Blueprint presets](#blueprint-presets)). Each stage is one headless Claude Code session. It gets its worker prompt, stage prompt and inputs, and replies with `outputs`, `next` and `message`.
4. A spec too big for one pull request lists delivery steps. Once you approve it, the breakdown stage makes each step a task of its own, wherever the task was asked: it gets a tracking issue, and a sub-issue in Linear or on GitHub when the task came from there. Start one with **Start step** on the parent task's page in the console, which offers it once the step before has merged, or in its origin: assign the Linear sub-issue to Feanor, or label the GitHub one `factory`. Its pull request closes only that step.
5. A stage that needs you (spec questions, spec approval, an unclear request) posts its message and waits. Your reply resumes that stage. So does a review (Comment or Request changes) you submit on the task's pull request: the factory reads it, pushes fixes to the same branch and says in its handoff how it handled each comment. An empty approval does nothing.
6. The factory opens draft pull requests only, and marks one ready for review when its work and [its own review](#review) are done. Merging stays with you.

Only comments from repo owners, members and collaborators reach the factory. Issue and payload text is passed to workers as untrusted data.

| Piece        | Where                                                                    |
| ------------ | ------------------------------------------------------------------------ |
| Trigger      | `.github/workflows/factory.yml`, a reusable workflow; each repository calls it |
| Runner       | `.factory/runner/run-stage.ts`                                           |
| Definition   | `.factory/`: `factory.yaml`, workers, stages, skills, automations         |
| Task state   | One hidden comment on the tracking issue                                 |
| Webhooks     | `.factory/relay/`: a Cloudflare Worker that verifies webhooks and dispatches |
| Console      | `console/`: a web console to ask for tasks, answer them, and see the blueprint, automations and runs |
| Integrations | Optional: Linear, through the relay's `/linear-agent` route (agent sessions from mentions and assignments) |

## Use the hosted Feanor

The hosted control plane needs no token from you except the Claude secret, and adding a repository happens in one place: **Add a project** in the console (`/add`).

1. **Open Add a project** in the console and sign in with GitHub. It lists the repositories of every GitHub App installation you can reach, marked connected or with no integration. **Add repositories on GitHub** opens GitHub's page for installing the App or adding repositories to it, and GitHub sends you back to Add a project. You need admin on a repository to add it.
2. **Pick the repository** and work through its steps. Each step shows done, to do or blocked, from live data, so you can leave and pick it up again:
   - **Permissions.** The console checks what the installation granted and lists anything missing, with a link to accept it on GitHub.
   - **Setup pull request.** **Open the setup pull request** adds the caller `.github/workflows/factory.yml` (with your control plane's URL as its `relay-url` input) and a starter `.factory/factory.yaml`. It adds only the files the repository doesn't have and never overwrites one; a file you already have is shown as "kept as is". **Merge** merges it when nothing blocks it, and otherwise says what does (a required check or review) and links to the pull request.
   - **Claude secret.** `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY`. With the App's optional Secrets permission you paste it in the console: your browser encrypts it with the repository's public key, so the control plane only ever sees ciphertext and stores nothing. Without that permission, or if you prefer, run the command and choose **Mark done**:

```sh
claude setup-token                                          # then:
gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo <owner>/<name> # or: ANTHROPIC_API_KEY
```

3. **Connect Linear** (optional, recommended). Pick the Linear team or project whose issues go to the repository, or choose **Skip**: without it, the repository works from the console and GitHub issues. **Connect Linear** first if the console doesn't know your workspace yet; an admin adds Feanor to the workspace once (`/install/linear`), and it then shows up in the `@` picker. Moving a team or project from another repository asks first.
4. **Ask for a task.** Use **New task** on the repository's pages in the console, put the `factory` label on a GitHub issue, or, with Linear connected, mention `@feanor` on an issue in the connected team or project (or assign it to Feanor). Feanor opens draft pull requests only, and the runs use your own GitHub Actions minutes. `@feanor` is the documented mention; `@factory` still works as an alias.

**Remove project** on the same page disconnects the repository from your integration accounts and links to the installation's settings on GitHub, where you remove the repository from the App. It doesn't touch the repository: `.factory/`, the workflow and the secret stay, and until the App is removed it still takes tasks from the console and GitHub.

### Tasks from the console

**New task** takes a title and a markdown description. It creates the tracking issue, as Feanor's GitHub App, and starts the task. The task's questions wait in the console, and so do its approvals. If the first run doesn't start within a minute, the task says so and offers **Try again**.

**Images** in the description are private: they are stored in the relay's R2 bucket (the `TRACES` binding), and only people who can push to the repository, signed in to the console, and the repository's own runs can open them. GitHub can't show them, so the tracking issue links to them instead. PNG, JPEG, GIF and WebP, up to 10 MB each. An image no task uses is deleted after a day, and the others after `UPLOAD_RETENTION_DAYS` days, a var in `wrangler.jsonc` (default `90`; `0` keeps them). Without the bucket, New task takes text only.

**Answering.** Any task can be answered in the console, wherever it was asked. The answer is also posted where the task was asked, in the Linear session or on the GitHub issue, as "ann (in console): …".

### Integrations

Each repository has an **Integrations** page in the console (`/r/<owner>/<name>/integrations`): what can be connected, what is, and as what. The console and GitHub are always on. People who can push to the repository see it, and those with admin connect, change and disconnect there. You connect only your own accounts; of connections from other accounts, the page says only how many there are.

An integration that can post events can also be connected for output only: it starts no tasks and takes no replies, and gets a short message, with links to the task in the console and in its origin, for each event you choose: a question asked, a pull request ready, a task done, a task failed, or a task the watchdog flagged. None of today's integrations can post events yet; Slack is meant to be the first. A Linear step started in the console has no agent session, so its messages are comments on its sub-issue, and it is answered in the console.

Disconnecting stops new tasks from there. Tasks already started keep running, and once nothing in that account is connected to the repository, they talk only in the console: nothing more is posted to it, and a reply there is answered with a link to the task in the console.

### What the GitHub App asks for

- **Permissions** (repository permissions): Contents, Pull requests, Issues, Workflows and Actions read and write, and Checks and Metadata read-only. Issues lets the control plane create each task's tracking issue (a private repository refuses with `create tracking issue: 403` without it). Actions lets the console list runs on a private repository and lets Stop cancel them. Checks lets the console's pull request panel show CI. Add a project reports any of these, except Checks, that an installation hasn't accepted. A permission added to the App later takes effect only after the installation's owner accepts it on GitHub.
- **Secrets (optional), read and write:** lets the console show whether the Claude secret exists and set it. The trade-off: an App with Secrets write can overwrite any repository secret on the repositories it is installed on, though Feanor only ever writes `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, and only when you submit the form. Leave it off and use `gh secret set` instead.
- **Events:** tick Pull request review. Without it, reviews on factory pull requests do nothing. Installation and Installation repositories aren't in GitHub's list of events to tick: GitHub sends them to every App.

## Self-hosting

**Forking the factory?** Nothing to edit. The workflow checks out the repository it lives in, at the commit it was called at (`job.workflow_repository` and `job.workflow_sha`), so calling `<you>/feanor/.github/workflows/factory.yml@v1` runs your fork's runner and defaults. When that repository is the calling one, as in Feanor's own `factory-self.yml`, the second checkout is skipped.

Feanor has one mode: hosted. Run your own control plane when you want your own Linear app and GitHub App, or your own data. It is a Cloudflare Worker with a D1 database, and it serves any number of Linear workspaces and repositories. Comments at the end of `.factory/relay/wrangler.jsonc` list every variable and secret.

**Moving from single mode?** Single mode is gone: personal tokens (`GITHUB_TOKEN`, `LINEAR_API_KEY`), the Linear label poll, the `/linear` webhook and the workflow's schedule no longer exist. Follow these steps instead, then remove the old secrets.

1. **Create the GitHub App** (Settings → Developer settings → GitHub Apps → New GitHub App). Create it before the Linear app, which needs its bot's name.
   - **Name:** give it a name of its own. "Feanor" is taken on GitHub. The App's slug is the last part of its settings URL, `github.com/settings/apps/<slug>`; set it as `GITHUB_APP_SLUG` in step 4.
   - **Permissions and events:** as in [What the GitHub App asks for](#what-the-github-app-asks-for). Webhook URL `https://<your worker>/github`, with a webhook secret you keep for `GITHUB_WEBHOOK_SECRET`.
   - **Setup URL:** `https://<your worker>/install/github`, with "Redirect on update" on, so installing the App or adding repositories to it later returns to Add a project.
   - **Callback URL:** add `https://<your worker>/console/auth/callback`, for the console's sign-in. "Request user authorization (OAuth) during installation" isn't needed. If you turn it on, GitHub disables the setup URL and sends the user to the callback URL after installing instead, so add `https://<your worker>/install/github` as a callback URL too.
   - **Private key:** generate one and keep it in a password manager. Step 4 converts it and loads it into the Worker.
2. **Create the Linear app** (Settings → API → OAuth applications). Set the redirect URL to `https://<your worker>/install/linear/callback`, and add `https://<your worker>/console/auth/linear/callback` too, for Connect Linear in the console. The form has no actor or scope fields: `/install/linear` asks for `actor=app` and the scopes `read`, `write`, `app:assignable` and `app:mentionable` itself. Set the GitHub username to the GitHub App's bot, `<slug>[bot]` (leave it blank until the GitHub App exists). Turn on webhooks with the URL `https://<your worker>/linear-agent` and tick:
   - **Agent session events**, which start and resume tasks.
   - **OAuth authorization events** (not "OAuth app" events), so an uninstall removes the stored token.
   - The **Issues** data change event, so a Done or Canceled issue closes its tracking issue. No other data change events are needed.

   Keep the webhook signing secret for `LINEAR_AGENT_WEBHOOK_SECRET`.
3. **Build, deploy, and apply the migrations.** Turn on R2 for your Cloudflare account first (**R2 object storage** in the dashboard): it holds the full transcripts of [run traces](#run-traces), and the deploy fails without it. To run without R2, delete `r2_buckets` from `wrangler.jsonc`. `wrangler.jsonc` is set up for Feanor's own Worker. Set your Worker's `name` and its `vars`, and delete `database_name` and `database_id` from the D1 binding: the first `npx wrangler deploy` then creates your own database (named after the Worker) and writes its ID back to `wrangler.jsonc`, and creates the R2 bucket. Apply the migrations in `.factory/relay/migrations/` after that first deploy:

```sh
cd .factory/relay
pnpm install --frozen-lockfile   # the relay's own zod, and the pinned wrangler
pnpm run build                   # installs the runner and the console, then builds the console; deploy fails without it
npx wrangler deploy              # creates the D1 database the first time
npx wrangler d1 migrations apply DB --remote
```

4. **Set the variables and secrets**, then deploy again with `pnpm run deploy` from `.factory/relay`, which applies any new migrations and then deploys (`pnpm run build` first whenever the console changes). Wrangler bundles `src/index.ts` directly; `pnpm run build` only builds the console. `pnpm typecheck` there checks the Worker, and `npx wrangler deploy --dry-run` bundles it without deploying. A webhook body that fails its schema now gets `400` with the failing fields, and is logged; check the Worker's logs if Linear or GitHub reports failed deliveries after a deploy. Set: `GITHUB_APP_SLUG` as a var in `wrangler.jsonc`'s `vars` (or as a secret: Wrangler replaces the Worker's vars on every deploy, so a var set only in the dashboard is lost); `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_AGENT_WEBHOOK_SECRET`, `TOKEN_ENCRYPTION_KEY`, `GITHUB_APP_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` and `GITHUB_APP_PRIVATE_KEY` as secrets with `npx wrangler secret put <NAME>`. GitHub downloads the private key as PKCS#1 and the Worker needs PKCS#8 (`BEGIN PRIVATE KEY`), so convert and load it in one step, then delete the downloaded file:

   ```sh
   openssl pkcs8 -topk8 -nocrypt -in ~/Downloads/<slug>.<date>.private-key.pem | npx wrangler secret put GITHUB_APP_PRIVATE_KEY
   ```

   `TEMPLATE_REPO` and `TEMPLATE_REF` choose where the setup pull request reads the template from. Optionally `MONITOR_WEBHOOK_SECRET` (a Standard Webhooks `whsec_` secret) enables `/error-monitor`. `FEANOR_WORKFLOW_REPO` (default `Jopgood/feanor`) names the repository whose `.github/workflows/factory.yml` may call the relay's `/runner/*` routes: the relay accepts an Actions OIDC token only when its `job_workflow_ref` is that workflow, at any ref, and its `event_name` is `issues`, `issue_comment`, `repository_dispatch` or `workflow_dispatch`. A token from any other workflow, including a copied `factory.yml` in the repository itself, gets `403`. A fork that runs its own relay and its own reusable workflow sets it to the fork. A new `LINEAR_AGENT_WEBHOOK_SECRET` can take a minute or so to take effect after `wrangler secret put`; a `401` on `/linear-agent` in that time doesn't mean the secret is wrong.
5. **Add to Linear,** from `https://<your worker>/install/linear`.
6. **Add projects in the console.** Open `https://<your worker>/add`, sign in with GitHub and add each repository as in [Use the hosted Feanor](#use-the-hosted-feanor). The setup pull request writes your Worker's URL into the caller's `relay-url` input, which is how runs report back to it, so there is no repository variable to set. A `FEANOR_RELAY_URL` repository variable, where one is already set, still wins. See [`console/README.md`](console/README.md#hosting) for the console itself. The runner posts to Linear only through the relay: with no relay URL it posts nothing. It also reads through the relay: at the start of every run, replies included, it fetches the task's Linear issue as it is now (`GET /runner/issue`: title, description, status and the last 20 comments), gives it to the stage, and says when the description has changed since the task started. A stage can read it again mid-run with `node .factory/runner/linear-issue.ts <issue id>`. The route only serves the calling repository's task issues and their parents and sub-issues.

The factory pushes and opens pull requests as the Feanor GitHub App, not with the workflow's own token, so no repository setting needs changing: neither "Read and write permissions" nor "Allow GitHub Actions to create and approve pull requests". The runner gets a short-lived installation token for its own repository from the relay (`POST /runner/token`, authenticated by the job's OIDC token) and renews it during long runs. GitHub starts no workflows for work done with a workflow's own token, so this is what makes CI start on factory pull requests without approval. The App needs Contents, Pull requests, Issues and Workflows write. Pull requests and comments show as the App's bot; commits are authored as `feanor[bot]`. If the relay can't be reached, the run falls back to the workflow token and warns.

Work starts only when someone mentions or assigns Feanor in Linear. Workers follow your repository's `AGENTS.md` for which checks to run; the Install step runs `pnpm install --frozen-lockfile` when the repository has a `pnpm-lock.yaml`, and workers can run any other setup themselves.

### Activity log, watchdog and retention

Your relay keeps its own activity log in its D1 `activity` table (`migrations/0006_activity.sql`): webhooks, dispatches, console actions, runs, stages, gates and errors, one row each. Messages come from Feanor's templates; a row never holds a prompt, a reply, issue text or a secret. The runner posts its rows to `POST /runner/activity`, and the workflow's last step, `Report run end`, posts how each run ended, even when it was stopped or timed out. A relay that can't be reached never fails a run.

The runner also reads the log back (`GET /runner/activity?issue=`). When a stage is retried, from the console or by a reply to a task that failed, was stopped or died, its prompt gets the task's latest 20 warnings, errors and stops, and the run's log prints them under `Retry context`. A first run, or an answer to a waiting stage, gets none.

- **Watchdog.** The Worker's cron trigger (`triggers.crons` in `wrangler.jsonc`, every 5 minutes) flags a dispatch whose run didn't start within 10 minutes, a run that didn't report its end 130 minutes after it started, and a Linear request with no answer after 2 minutes. Each flag is a `watchdog.flagged` row, and the task's integration is told once: Linear gets an error activity on the agent session, which ends "Thinking…", and a GitHub task gets a comment on its tracking issue. An integration that isn't set up (no `LINEAR_CLIENT_ID`, or no GitHub App) isn't told. Output connections that chose the event are told too. `wrangler deploy` sets up the cron from `wrangler.jsonc`; nothing else is needed.
- **Merges and reverts.** The same cron asks GitHub, at most once an hour per repository, how the pull requests Feanor reviewed ended, and reads the default branch's new commits for reverts of the merged ones, for 90 days after each merge. It uses the App's existing permissions. A repository it can't read is a `warn` row, and is tried again an hour later.
- **Retention.** The same cron deletes rows older than `ACTIVITY_RETENTION_DAYS` days, a var in `wrangler.jsonc` (default `30`). Set `0` to keep every row. Run traces have their own setting, `TRACE_RETENTION_DAYS` (see [Run traces](#run-traces)).
- **Debug rows** are dropped unless the `LOG_DEBUG` var is set. A Linear webhook that needs nothing done (from a guest, Feanor's own, a duplicate) writes only debug rows.
- **Sending activity to your own store.** Every row is also printed to [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) as one JSON line with the same fields, so the dashboard can filter by `repo`, `kind` or `level`. Cloudflare can [export Workers Logs over OpenTelemetry](https://developers.cloudflare.com/workers/observability/opentelemetry-export/) to any OTLP destination, such as Grafana Cloud, Honeycomb, Axiom, Sentry, PostHog, New Relic or your own receiver, with no Feanor code:
  1. In the Cloudflare dashboard, go to **Observability → Destinations → Add destination**, choose **Logs**, and enter your provider's OTLP logs endpoint and authentication headers ([providers and endpoints](https://developers.cloudflare.com/observability/export/opentelemetry/)).
  2. Name that destination in `wrangler.jsonc`, then deploy again:

     ```jsonc
     "observability": { "enabled": true, "logs": { "enabled": true, "destinations": ["<destination name>"] } }
     ```

  D1 stays the source the console reads, so the console works whatever else you choose.

### Feanor's hosted Worker

The hosted control plane is the `feanor-hosted` Worker, deployed from `.factory/relay` with `wrangler.jsonc` as committed. Its secrets are set in Cloudflare, not in the repository. [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) deploys it on every push to `main` that touches the relay, the runner or the console, and builds every pull request that does as a Worker Preview, without touching production. Each build shows as Cloudflare's check run on the commit. It doesn't wait for GitHub Actions; every change reaches `main` through a pull request whose checks passed, and "Require status checks to pass" on `main` enforces that.

One-time setup, in the Cloudflare dashboard (Workers & Pages → `feanor-hosted` → Settings → Builds):

1. **Connect** the repository, and approve Cloudflare's GitHub App for `Jopgood/feanor` only.
2. **Production branch:** `main`. **Root directory:** `.factory/relay`.
3. **Build command:** `pnpm run build` (installs the runner and the console, then builds the console, which Wrangler uploads from `console/dist`). **Deploy command:** `pnpm run deploy` (applies any new D1 migrations with `wrangler d1 migrations apply DB --remote`, then `wrangler deploy`).
4. **Build watch paths:** include `.factory/relay/*`, `.factory/runner/*` and `console/*`, so a docs-only merge doesn't deploy.
5. **Previews Base:** turn on **Builds for Preview branches** and keep the Preview command `npx wrangler preview`. A pull request's build then builds the relay and the console and deploys a [Worker Preview](https://developers.cloudflare.com/workers/previews/), so the check run shows whether the change builds. Previews don't inherit production's vars, bindings or secrets, and `wrangler.jsonc`'s `previews` block is empty, so a Preview has no D1 database or R2 bucket and never touches production data; its URL doesn't serve a working relay.
6. **Build token:** the token Workers Builds creates can deploy the Worker but can't change D1, so the migrations step fails without more access. In My Profile → API Tokens, edit that token and add **Account → D1 → Edit**. Check that it also has **Account → Workers R2 Storage → Edit**, which Cloudflare gives it by default: the deploy creates the bucket for run traces, and R2 must be turned on for the account.

Manual fallback, from `.factory/relay` with `npx wrangler login` done:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run deploy   # or only the Worker: npx wrangler deploy
```

## Layout, versions and releasing

Feanor's machinery lives in this repository, under version tags. A repository that uses it holds only a short caller, its own `.factory/factory.yaml` and any overrides.

- **Caller.** `.github/workflows/factory.yml` in your repository is [`.factory/templates/factory-caller.yml`](.factory/templates/factory-caller.yml): the triggers, `run-name` and `permissions` (a called workflow can't set them), and one job, `uses: Jopgood/feanor/.github/workflows/factory.yml@v1` with `secrets: inherit`. `repository_dispatch` has no `types:` list, so a new dispatch type needs no edit in your repository.
- **Two roots.** The reusable workflow checks out your repository at the workspace root, and Feanor at the called version into `.feanor/` (excluded through `.git/info/exclude`, so workers never commit it). The runner runs from `.feanor/.factory/runner/`. Stages, workers, skills, automations and any `file:` path resolve from your `.factory/` first, then Feanor's `.factory/` at the same version. A file in your repository replaces the default of the same path entirely. Your `factory.yaml` is merged over Feanor's per top-level key; a key you set wins whole. The blueprint is the exception: it merges over a preset, by stage name (see [Blueprint presets](#blueprint-presets)).
- **Feanor on itself.** [`factory-self.yml`](.github/workflows/factory-self.yml) calls `./.github/workflows/factory.yml`, so a change is tested before it is tagged. Both roots are the same directory and the second checkout is skipped.
- **Concurrency.** Set per job in the reusable workflow: one task per issue, queued rather than cancelled, and a stop in its own group.
- **Versions.** `v1` is a floating tag that callers pin to. Moving it upgrades every repository on it at once. A breaking change gets `v2`, with release notes saying what to change in callers.
- **Upgrading.** Nothing to do for a move within `v1`. For a new major, change `@v1` in your caller.
- **Overrides.** Add a file under your `.factory/` at the same path as a default (for example `.factory/stages/implement.md`) to replace it, or set a top-level key such as `agentDefaults` in your `factory.yaml`. Change the blueprint through `blueprint:`, which merges over its preset.

### Blueprint presets

A preset is a whole blueprint in `.factory/presets/<name>.yaml`, found through the two roots like any other file, so you can add your own preset or replace one of Feanor's. Pick one in `factory.yaml`:

```yaml
blueprint:
  preset: bare   # leave it out for pipeline
```

- **`pipeline`** (the default): triage, then spec or implement, a [review](#review) of the pull request, breakdown for a spec with several steps, and handoff ([`presets/pipeline.yaml`](.factory/presets/pipeline.yaml)).
- **`bare`**: one stage, `bare`, on `opus`. Its worker has an empty system prompt, and its short prompt says to do the issue, follow the repository's `AGENTS.md`, open a draft pull request and ask only for product decisions. The runner's rules and result format are still added. It can wait on you, and its message is the final report. It has no handoff and creates no sub-issues. Its [review](#review) is off until you turn it on ([`presets/bare.yaml`](.factory/presets/bare.yaml)).

The rest of your `blueprint:` merges over the preset. A top-level key (`worker`, `start`) replaces the preset's. `stages` merge by name: a stage in both gets its fields merged, yours winning, and `to` is replaced whole. `review` is merged setting by setting. A stage only in yours is added. For example, `stages: { bare: { model: sonnet } }` runs `bare` on Sonnet, and a full blueprint written out before presets keeps working, merged over `pipeline`. A preset with no file fails the run with an error that names it.

### Gates

The runner enforces these itself, whatever a prompt or a requester says.

- **No merges.** The factory never merges, even when asked. Every `claude` run gets [`runner/hooks/settings.json`](.factory/runner/hooks/settings.json) with `--settings`, which registers a `PreToolUse` hook on `Bash` ([`hooks/block-merge.ts`](.factory/runner/hooks/block-merge.ts)). It blocks `gh pr merge`, `gh api` calls to a `/merge` or `/merges` endpoint (and the GraphQL merge mutations), and `git push` to the default branch, whether through an explicit refspec (`main`, `HEAD:main`) or a bare push while on it. The model is told merging is your job. After each run the runner also compares the default branch's head with the one it recorded before the run, and lists pull requests merged during the run by the factory's bot. If it finds either, it stops the task with the result `gate:merge` and tells you the commit or pull request. It reverts nothing; check the change, then mention the factory to restart. A head that moved because someone else merged a pull request during the run doesn't count.
- **Approval.** A route can carry `gate: approval`. The runner takes it only if your newest reply since the stage last waited is an explicit approval: the console's **Approve** button, or a reply of "approved" (capitals and punctuation don't matter). Otherwise the stage waits with the result `gate:approval` and an **Approve** option. Any other reply is feedback, and the stage runs again on it. The `pipeline` preset gates spec's routes to `implement` and `breakdown`.

- **Repository rules.** `blueprint.rules` lists path rules, each `{name, changed, require}`. A rule fails when the pull request changes a file matching one of its `changed` globs and no changed file matches one of its `require` globs. With no `require`, any change matching `changed` fails it. After any stage that outputs `pr`, the runner reads that pull request's changed files (a renamed file counts under both names) and checks every rule. A failure makes the stage wait with the result `gate:rule:<name>`, naming the rule and the files that broke it. Your reply runs the stage again, and its prompt includes the failure. Every stage's prompt also lists the rules. Globs match the whole path from the repository root: `*` and `?` stay within one folder, `**` spans any number, `{a,b}` is either, and dots are ordinary characters, so `**/*.yml` matches `.github/workflows/ci.yml`. A path ending in `/` means everything under it.
- **Budget.** `blueprint.budget_usd` sets a budget per task, in US dollars. It's off when unset, and neither preset sets one. Before each run, the runner reads the task's cost so far from the relay, along with an estimate for the stage: its highest cost earlier in the task, or $0 the first time. If the cost so far plus the estimate would go over, the stage doesn't run. It waits with the result `gate:budget` and a message giving the spend, the budget and the estimate, with two options: **Raise the budget to $N** (the next whole dollar above the cost plus twice the estimate) and **Stop**. A reply of "raise the budget to $N" (any capitals, `$` optional, decimals allowed) with N above the spend stores the raise in the relay's D1 and runs the stage. "Stop" stops the task, and any other reply asks again. Each run also gets `--max-budget-usd` set to what's left of the budget, so one run can't go far over it. A stage can have a `budget_usd` of its own, a limit for each of its runs, and the smaller of the two applies. Without a relay, the cost so far is the state's running total, the estimate is $0, and a raise lasts only for that job.

```yaml
blueprint:
  budget_usd: 20
  rules:
    - name: migrations-need-tests
      changed: [".factory/relay/migrations/**"]
      require: [".factory/relay/src/*.test.ts"]
    - name: no-generated-types
      changed: ["**/worker-configuration.d.ts"]
```

**Protect your default branch.** The hook and the check are the factory's own guard, not GitHub's. Branch protection (or a ruleset) on the default branch that requires a pull request and a review is the guard GitHub enforces, and we recommend it. The runner works without it.

### Review

In `pipeline`, a review runs after implement and before you hear anything. In `bare` it is off; one line turns it on, and bugs then go back to `bare`:

```yaml
blueprint:
  preset: bare
  stages: { bare: { to: review } }
```

1. **Finders** read the diff and the code around it, one per lens: `regressions`, `security`, `intent` (does it do what the approved spec or the issue asked?) and `rules` (does it follow `AGENTS.md` and `REVIEW.md`?).
2. **Verifiers** then judge every finding, each on their own. The runner counts their votes: a finding stays when 2 of 3 say it is real, and is a bug only when 2 say that too.
3. **Bugs go back** to implement in one batch, at most twice. Each later review covers only the new commits, and checks those bugs again.
4. **You get one GitHub review** at the end, on the pull request, with a line comment for each bug that is still open. Nits and problems that were there before are listed in its summary. The pull request is then marked ready, even with bugs open, and the handoff says how many.

The review is skipped when there is no open pull request in the repository, or the stage before didn't say its work is complete; the pull request then stays a draft. A review that fails is tried once more, unless it stopped at its own `budget_usd`: the same budget would stop it again. One stopped by what was left of the task's budget waits for you to raise that, then runs again. If it can't finish, the GitHub review starts with "Not fully reviewed" and why, with the amount spent when the budget stopped it. After your own review, only the new commits are reviewed.

**`REVIEW.md`** at your repository's root says what matters in a review there and what to ignore. It is optional. It and `AGENTS.md` are read from the default branch, so a pull request can't loosen its own review.

Settings, under `blueprint.stages.review`. Set only the ones you want to change:

| Setting | Default | What it does |
| --- | --- | --- |
| `model` | `opus` | The model for the review and its subagents. |
| `budget_usd` | `10` | The most one review run may cost. With the default rounds there are at most 3 runs, or 6 if each is tried again after a failure that wasn't its budget. A task budget with less left lowers it. |
| `review.lenses` | all four | One finder each, from `lenses/<name>.md`. Add a file to your `.factory/lenses/` for a lens of your own, or to replace one. |
| `review.verifiers`, `review.quorum` | `3`, `2` | How many vote, and how many must agree. |
| `review.max_rounds` | `2` | How many times bugs go back (0 to 5). |
| `review.fix` | `implement` | The stage that fixes them. `false` makes every bug a comment; set `to: handoff` with it. |
| `review.nits` | `true` | Whether nits are reported. |

To turn the review off in `pipeline`, set `stages: { implement: { to: handoff } }`. A stage of your own named `review`, with its own `prompt` and `to` and no `review` settings, replaces this one.

**What it can't do.** The review never pushes. Its run gets no GitHub or OIDC token and no git credentials, the files that hold the App's token are taken away while it runs, and the hook blocks `git push` and `gh`. This is not a sandbox: it runs as the same user as the runner, so code that set out to read another process's memory or environment could. Known secrets are redacted from findings before they are stored or posted.

**Where it is kept.** Every review and all its findings and votes, rejected ones included, are in the relay's D1 (`migrations/0008_reviews.sql`). So are the outcomes of findings, review comments, and whether each reviewed pull request was merged or reverted (`migrations/0012_review_outcomes.sql`); nothing deletes them on a schedule. Without a relay it still works: each review covers the whole pull request, and rounds are counted from the task state, but no outcomes or comments are kept.

**What happened to each finding.** It is recorded as `fixed`, `wrong`, `unimportant` or `open`.

- **By Feanor:** a later review no longer finds the bug (`fixed`, or `wrong` when the fixing stage had changed nothing for it), or still does (`open`). A fixing stage that names its commit makes it `fixed` until the next review, once the runner has checked that the commit is on the pull request's branch.
- **By you:** reply to the finding's line comment, in your own words, that it is wrong or doesn't matter. The stage that handles your review records it, and it counts over anything Feanor sets later. A reply that isn't clear records nothing, and neither does resolving the thread.
- **In the console:** a task's page lists its findings, each with its outcome, who or what set it and **Change outcome**, which takes a note too. Anyone who can push to the repository can use it, after the merge as well, and it counts over anything Feanor sets later.

A finding still open when its pull request is merged reads "Left open at merge", and those of one that was closed read "Closed without merging".

When your review starts a run, its summary and line comments are recorded too, with known secrets and common token formats redacted, and then what the run did about each. They are on the task's page too.

**The Reviews page** of a repository in the console shows how the reviews of its merged pull requests turned out, for each preset, over 30 days, 90 days or all time: how many confirmed bugs were fixed, wrong, didn't matter or were left open, how many rounds it took to pass, and how many pull requests were reverted or not fully reviewed. Nits and pre-existing problems are in a table of their own. A pull request counts for the preset of its first review, and a merge or a revert can take an hour to show.

**Testing a change to the review.** The incident eval replays the review over past pull requests with known bugs (`evals/review/<id>.yaml`) and reports how many it catches:

```bash
node .factory/runner/eval.ts --preset pipeline
```

Run it in a full clone, with `claude` installed and signed in. It reads lenses, prompts and presets from your working tree, and costs at most $50 (`--budget` changes that). You can also start the `review-eval` workflow by hand in Actions; nothing starts it on its own.

- **One change at a time:** `--set review.quorum=3` changes one setting, and `--rules <folder>` uses other rule files. `--compare <report>` shows the difference from an earlier run, and `--case <id>` runs one case. `--help` lists the rest.
- **What the review sees:** a clone that ends at the case's head commit, with `AGENTS.md` and `REVIEW.md` as they were at its base. Nothing is posted, pushed or stored. This is not a sandbox: your checkout, which has the fixes, is on the same machine, so the report flags a run that named its folder. The pull requests are also public, and a run could look one up.
- **What counts:** a separate judge run, which alone sees the fixes, matches findings to the known bugs. Only a confirmed bug with the same root cause is a catch. One that was voted down, or confirmed as less than a bug, is a near miss.
- **If you disagree with the judge,** edit `verdicts.json` in the report folder and run `--rescore <report>`. It costs nothing.

There are only a few cases, so one extra catch is a hint: repeat the run before you keep a change.

### Run traces

Every stage run that starts `claude` leaves a trace: what it did, turn by turn. The runner uploads it to the relay after the stage's message is posted, in two parts.

- **Spans**, in the relay's D1 (`migrations/0007_traces.sql`): the stage's turns, tool calls and subagents as a tree, with time, tokens, cost, errors and short previews. Tokens and cost per turn come from Claude Code's telemetry, sent only to the runner on `127.0.0.1` and without prompts or tool content. A number that can't be read is `null`, never a guess.
- **The full transcript**, redacted and gzipped, in the relay's R2 bucket (the `TRACES` binding). Its first line is Feanor's own, with the prompt, worker, model and effort. One over 50 MB compressed loses its images first, then has each tool result cut to 100 KB.

A stage cut off by Stop, a timeout or a crash keeps what it did up to then, with the status `interrupted`: the workflow's `Upload unfinished traces` step uploads it, and tries any failed upload again. An upload that fails never fails the run.

**In the console.** Each step on a task's page links to its trace, `/r/<owner>/<name>/traces/<id>`, and so does the row of a finished stage in the Activity view and the task's timeline. The page shows the spans as a waterfall, with a search, "Errors only", and the full input and output of the span you open; `?span=<n>` links to one span. Interrupted runs are rows of their own in the task's steps. A step with nothing to open says **Trace expired** or **No trace**. When the full transcript isn't stored, the page says so and shows the previews.

**Who can read them.** People who can push to the repository, in the console and through its API: `GET /api/repos/<owner>/<name>/traces/<id>` for the spans, and `…/<id>/transcript` for the transcript. The task's detail gives each step's trace. A run can write traces only for its own repository, and can't replace one.

**The artifact.** Once the relay has a transcript, it isn't in the Actions run's artifact. Without a relay, without a bucket, or when the upload failed, the redacted transcript and its spans go in the `factory-run-<run id>` artifact instead, under `transcripts/`, kept for 30 days. A repository's artifacts can be downloaded by anyone who can see its runs, which on a public repository is anyone signed in to GitHub.

**Retention.** The relay's cron deletes traces older than `TRACE_RETENTION_DAYS` days, a var in `wrangler.jsonc` (default `30`), from R2 and then D1. Set `0` to keep every trace. The task's steps, with their cost and time, stay. If you remove the `TRACES` binding later, the traces that have a transcript stay until it is back, so no transcript is left in the bucket with nothing pointing to it.

**Redaction.** The runner redacts both parts before they leave the job: the value of every variable in the job whose name looks like a secret (`TOKEN`, `SECRET`, `KEY`, `PASSWORD`, `CREDENTIAL`, `PRIVATE`), every GitHub token the run was given, the same values JSON-escaped, URL-encoded, base64-encoded or cut short, and common token formats. It then searches the result again for every known value. If one is still there, neither part is kept, and the run's log has a warning. A secret that isn't in the job's environment and has no known format, or that was deliberately disguised, isn't recognised.

**Images** and other base64 files are replaced with a note of their type and size. To keep them, set this in your `factory.yaml`:

```yaml
traces:
  images: true
```

Redaction can't see a secret shown in a picture. With this on, a screenshot of a page that shows a key, a token or personal data is shown as it is to everyone who can read the trace, or download the artifact when the trace is there.

**Export over OpenTelemetry (optional).** The relay can also send each trace to a tool that takes OpenTelemetry, such as Langfuse. It is off until you set a destination:

| Setting | Kind | What it does |
| --- | --- | --- |
| `TRACE_EXPORT_URL` | var in `wrangler.jsonc` | The receiver's full traces URL, used as written; it usually ends in `/v1/traces`. Setting it turns the export on for every repository on the relay. |
| `TRACE_EXPORT_HEADERS` | secret (`npx wrangler secret put TRACE_EXPORT_HEADERS`) | Request headers, usually credentials, as `name=value,name=value`. Percent-encode a comma or a `%` in a value (`%2C`, `%25`). |
| `TRACE_EXPORT_PREVIEWS` | var in `wrangler.jsonc` | `"true"` also sends the redacted previews of inputs and outputs, 200 characters each. Off by default. |

For Langfuse, the URL is `https://cloud.langfuse.com/api/public/otel/v1/traces` (or your region's or your own host), and the headers are `Authorization=Bearer <secret key>,langfuse-project-id=<project ID>,x-langfuse-ingestion-version=4`.

- **What is sent:** the spans in D1, once they are stored, as OTLP/HTTP JSON: structure, names (the repository, the stage, tools and the short descriptions of subagents), times, tokens, cost and errors. The full transcript is never sent. The trace's ID is Feanor's, without the dashes.
- **Names** follow OpenTelemetry's [GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai), which are still changing; they are all in `.factory/relay/src/trace-attributes.ts`. Stages and subagents are `invoke_agent` spans, turns `chat`, and tool calls `execute_tool`. What the conventions don't cover starts with `feanor.`, such as a span's name in the console (`feanor.name`). Previews are sent as JSON strings, because Langfuse doesn't unpack the nested values the conventions ask for.
- **Tokens:** `gen_ai.usage.input_tokens` includes cached tokens, which the console's span panel shows apart. A stage's or subagent's `gen_ai.usage.*` covers only its own turns, and `feanor.total.*` includes the subagents inside it.
- **Cost** is `feanor.cost_usd`, because the conventions have no name for it. Langfuse keeps it as metadata. The cost Langfuse shows is its own estimate, and is missing for a model it has no price for.
- **When it fails,** the Activity view gets a warning, "Couldn't export a trace", with the reason. It isn't tried again, and the trace in Feanor isn't affected. Redirects aren't followed.
- **JSON only.** A receiver that takes only protobuf, such as Phoenix's own endpoint, needs an [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) in between.

### Moving a repository that carries a copy

A repository set up before the reusable workflow holds a full copy of `.factory/`. Check it out, then from a checkout of Feanor:

```bash
node .factory/migrate.ts <path to the repository> v1
```

The script clones Feanor at the tag (or use `--feanor-dir <checkout>`), deletes the `.factory/` files that are byte-identical to Feanor's, and keeps `factory.yaml`, files you changed and files Feanor doesn't have. It prints a warning for each kept file that differs from a default (it is an override from now on), replaces `.github/workflows/factory.yml` with the short caller, and opens a draft pull request. Use `--no-pr` to only change the working tree. Merge the pull request after the tag exists.

### Releasing

Every release has a fixed tag and release notes. `v1` is moved by hand; there is no release workflow yet.

```bash
# On main, after CI passes and a run of factory-self.yml has completed a task:
gh release create v1.2.0 --target main --generate-notes
git tag -f v1 v1.2.0 && git push -f origin v1
```

Roll back by moving `v1` to the previous fixed tag: `git tag -f v1 v1.1.0 && git push -f origin v1`.

## Develop

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the checks CI runs. To try the console without any tokens, install the runner and the relay, then run `pnpm fixtures` (`node fixtures/server.ts`, the real `/api` code over a fake GitHub) and `pnpm dev` in `console/`. See [console/README.md](console/README.md#run-it-with-fixtures).

To dry-run locally, set `FACTORY_DRY_RUN=1`, point `FACTORY_CLAUDE_BIN` at a fake `claude`, and set `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH` and `GITHUB_REPOSITORY`.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and checks, and [SECURITY.md](SECURITY.md) to report a vulnerability privately. Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Feanor is released under the [MIT License](LICENSE). The stage, worker and skill prompts started from Warp's MIT-licensed examples, and the license keeps their credit.

The name "Feanor" and any logo identify this project and are not covered by the license: forks are welcome, but please give them a different name.
