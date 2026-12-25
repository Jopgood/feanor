# Add a project from the console

## Summary
Today a repository joins Feanor in four steps across GitHub, the Worker's `/setup` page and the `gh` CLI. This change puts them in one console flow, **Add a project**: pick a repository, link a Linear team or project, review and merge the setup pull request, and add the Claude secret. The browser seals the secret, so the Worker only ever sees ciphertext. Each step's state comes from live data, so you can pick a half-finished setup up again. The same page removes a project. `/setup` is removed. Part of JOP-64.

## Behavior
1. **Entry.** The console sidebar has an **Add a project** item, at `#/add`. It uses the console's existing GitHub sign-in (`feanor_console`). `#/add/owner/name` opens the flow for one repository, and the address keeps the repository.
2. **Who may use it.** Every Add/Remove route checks that the signed-in user (a) can reach the repository's installation (it appears in `GET /user/installations` with the user's token) and (b) has **admin** on the repository (`permissions.admin` from `GET /repos/{o}/{r}` with the user's token). Otherwise the route returns 404, so whether the repository exists doesn't leak.
3. **Step 1: pick a repository.** The page lists the repositories of every installation the user can reach (`GET /user/installations/{id}/repositories`). Each one is marked *linked* or *not linked*, and repositories without admin access are shown disabled. An **Add repositories on GitHub** button opens `https://github.com/apps/<slug>/installations/new`, or the installation's settings page when there is exactly one. "Redirect on update" returns the user to `/install/github`, which then sends them to `#/add`. The `installation_repositories` webhook keeps `installations` up to date, as it does today.
4. **Permissions check.** For the chosen repository's installation, the console compares `permissions` and `events` from `GET /app/installations/{id}` (App JWT) with what Feanor needs:
   - Required permissions: Contents write, Pull requests write, Issues write, Workflows write, Actions write, Metadata read.
   - Optional permission: Secrets write. Without it, step 4 falls back to the command.
   - Required events: Pull request review. GitHub delivers Installation and Installation repositories to every App without a subscription, and doesn't list them in the installation's `events`.
   - When anything required is missing, the page lists it and links to the installation's settings page (`https://github.com/settings/installations/{id}`, or the organisation's) to accept it. The later steps still show, with a warning.
> **Changed by `specs/integrations.md` (step 3, JOP-132).** Linking Linear is now the last step before Done, optional and marked "Recommended", with **Skip** (behaviors 5, 8 and 10). It saves through `/api/repos/:owner/:repo/connections`, and its teams come from `GET /api/integrations`; the `link` routes and `/api/linear/teams` below are gone. **Remove project** deletes the connections of your own accounts (behavior 11).

5. **Step 2: link Linear.** The step lists the teams and projects of the console session's Linear workspace, as `/setup` does today. Saving writes the link (one repository per team or project).
   - When the console session has no Linear org, the step shows **Connect Linear**. That runs a Linear user OAuth (`actor=user`, read scope), reads `organization.id`, requires that org to be in `workspaces` (otherwise it offers **Add to Linear**, `/install/linear`), and stores the org in the console session.
   - When the chosen team or project already links to another repository, saving asks "Move the link from owner/other to owner/name?" and saves only after you confirm. The API refuses a move without `confirm: true` (409, naming the current repository).
   - A repository may be linked from several teams or projects. The step lists its current links.
6. **Step 3: setup pull request.**
   - **Done** when the default branch has both `.github/workflows/factory.yml` and `.factory/factory.yaml`.
   - Otherwise, when an open pull request from a `feanor/setup-*` branch exists, the console shows it: title, link, its files with contents (`GET …/pulls/{n}/files`), mergeable state, and what blocks the merge.
   - Otherwise an **Open the setup pull request** button runs `openTemplatePr`. That adds only the files that are missing, never overwrites, and writes the relay URL into the caller (behavior 9).
   - **Existing files:** when the default branch already has either file, the console shows it read-only beside the template's version, labelled "kept as is". The pull request adds only the missing file.
   - **Merge.** A **Merge** button merges with the App's installation token (`PUT …/pulls/{n}/merge`, merge method from the repository's allowed methods, preferring squash). First the console reads `GET …/rules/branches/{default}` and the pull request's `mergeable_state`. When required checks, required reviews or another rule block the merge, the button is disabled and the page says what blocks it and links to the pull request. The state is checked again on each visit and with **Check again**. There is no auto-merge or polling.
   - A failed merge (405 or 409) shows GitHub's message and leaves the step open.
7. **Step 4: Claude secret.**
   - Status: when the installation has Secrets read, `GET …/actions/secrets` shows whether `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` exists. Either one being present means done.
   - **With Secrets write:** you choose the name (`CLAUDE_CODE_OAUTH_TOKEN` by default, or `ANTHROPIC_API_KEY`) and paste the value. The browser fetches the public key (`{key, key_id}`) through the Worker, seals the value with libsodium's sealed box (`crypto_box_seal`), and sends only `{name, encrypted_value, key_id}`. The Worker forwards that to `PUT …/actions/secrets/{name}`. The field is cleared once the request is sent.
   - **Without Secrets permission:** the step says the App lacks the permission and links to accept it. It shows `gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo owner/name` with a copy button. A **Mark done** button stores the step as done for this repository in the browser (`localStorage`), because the Worker can't check it.
   - The command is offered in both cases, under "Prefer the command line?".
   - The Worker accepts only `name` ∈ {`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`}, a base64 `encrypted_value` of at least 48 bytes once decoded (the sealed-box overhead), and a `key_id`. It never logs the body, and it stores nothing in D1.
8. **Step 5: done.** When steps 1–4 are done, the page says the repository is ready, adds it to the repository switcher (the `/api/repos` cache for this user is cleared), and shows "Mention or assign Feanor on an issue in <team/project>" with a link to that team or project in Linear.
9. **Relay URL.** The setup pull request's caller passes `with: relay-url: <worker origin>` to the reusable workflow. `factory.yml` declares the `relay-url` input (optional, string) and sets `FEANOR_RELAY_URL: ${{ vars.FEANOR_RELAY_URL || inputs.relay-url }}`, so an existing variable still wins. The template's `factory-caller.yml` carries a placeholder line that `openTemplatePr` fills in with the request's origin.
10. **Each step shows its state:** done, to do, or blocked (with the reason). Opening `#/add/owner/name` again resumes at the first step that isn't done. No wizard state is stored on the server.
11. **Remove a project.** On `#/add/owner/name`, **Remove project** asks for confirmation, then deletes every `links` row for the repository in the session's Linear org. It then shows a link to the installation's settings page for removing the repository from the App. It doesn't delete `.factory/`, the workflow, the secret or `installations` rows. Links in other Linear orgs remain, and the page says so if there are any.
12. **`/setup` removed.** There is no `/setup` route and no redirect: the product has no users yet, so no old link needs to keep working. The HTML page and the `feanor_session` cookie are removed. `/install/github` (and its sign-in path) and `/install/linear` stay, and end at `/#/add` instead of `/setup`.
13. **Errors.** A GitHub or Linear call that fails shows that step's error with **Try again**, and the other steps still render. A bad request body returns 400 with the error text (`parseBody`).

## Technical design
**Relay (`.factory/relay/src/`)**
- `projects.ts` (new): the `/api/projects/*` routes, called from `api.ts` after the console session check.
  - `GET /api/projects`: the user's installations and their repositories, each with `linked`, `admin` and `installation_id`.
  - `GET /api/projects/:owner/:repo`: the state of every step: permission gaps, links, setup files on the default branch, the open setup pull request with its files, mergeability and blockers, and whether the secret exists. It also returns whether Secrets read and write are granted.
  - `PUT /api/projects/:owner/:repo/link` `{team, project?, confirm?}` and `DELETE /api/projects/:owner/:repo/link`.
  - `POST /api/projects/:owner/:repo/setup-pr` (open) and `POST …/setup-pr/merge` `{number}`.
  - `GET …/secret-key` returns `{key, key_id}`. `PUT …/secret` takes `{name, encrypted_value, key_id}`.
  - `GET /api/linear/teams` returns the session org's teams and projects.
  - `canManage(env, user, repo)` implements behavior 2. It uses the same per-user 60 s cache pattern as `visibleRepos`.
- `setup.ts`: keep `openTemplatePr`, `pointAt` and `SETUP_FILES`, and move them to `setup-pr.ts`. `openTemplatePr` gains a `relayUrl` parameter and returns `{url, number}`. Add `setupPrState` (find the `feanor/setup-*` PR, its files, `mergeable_state`, the branch rules) and `mergeSetupPr`. Delete the HTML page, `link`, `template`, `sessionCookie`, `readSession` and `SetupSession`. Move `handleGithubInstall`, `handleSignin` and `userInstallations` to `github-install.ts`, with `next` defaulting to `/#/add`.
- `linear-agent.ts`: the install callback no longer writes `feanor_session`. It sets the console session's org when there is a console session, and redirects to `/#/add`. Add a `/console/auth/linear` start and callback for **Connect Linear** (user OAuth, read scope).
- `console-auth.ts`, `schemas/cookies.ts`: `ConsoleSession` gains an optional `org`.
- `github-app.ts`: `installationInfo(env, id)` reads `GET /app/installations/{id}` with the App JWT. `REQUIRED_PERMISSIONS` and `REQUIRED_EVENTS` live in `types/permissions.ts`.
- `index.ts`: drop the `/setup*` route.
- `schemas/github.ts`: add zod schemas for installation info, user installation repositories, PR files, branch rules, the secrets list, the public key and the merge response. `schemas/api.ts` (or `body.ts` callers) gets the request bodies above.
- `wrangler.jsonc` comments: list the permissions and events, Secrets as optional, and "Redirect on update".

**Workflow and templates**
- `.github/workflows/factory.yml`: `on.workflow_call.inputs.relay-url`, with `vars` winning.
- `.factory/templates/factory-caller.yml`: a `with: relay-url:` line that `openTemplatePr` fills in.

**Console (`console/`)**
- `src/lib/route.ts`: `{kind: "add", repo: string | null}` for `#/add` and `#/add/owner/name`.
- `src/views/AddProject.tsx` (new): the repository list and the five steps (shadcn `Card`, `Badge`, `Button`, `Dialog` for confirmations, `Alert` for blockers). Add new shadcn components with the CLI, and keep `cn`.
- `src/lib/seal.ts` (new): `sealSecret(publicKeyB64, value) → encrypted_value b64` with `libsodium-wrappers` (new dependency) or its sumo-free build. The value never enters `api.ts`'s request helpers as plain text: `seal.ts` is the only code that receives it.
- `src/lib/api.ts`: clients for the new routes.
- `fixtures/server.ts`: seeded installations, repositories (one new, one with `.factory/` already, one half-done), Linear teams, a setup PR that is blocked by a required check, and an installation without Secrets permission. Its secret route asserts that the body has no plain value.

**Docs**
- `README.md`: replace the four manual steps and the `FEANOR_RELAY_URL` step with "Add a project in the console". Document the App permissions and events, Secrets as optional and its trade-off, and the `gh secret set` fallback.
- JOP-57's hosted setup docs (`README.md` self-hosting section and `console/README.md`) describe this flow.
- `specs/console-all-repositories.md` behavior 10 points at this spec.

## Decisions
- **Secrets: optional Secrets write (with Secrets read)**, over Secrets read only and over no Secrets permission. Write is the only way to set the secret from the console. Read is needed for both the status and the public key. Without either, the command plus **Mark done** still finishes the flow.
- **Existing `.factory/` or caller: read-only comparison, and add only the missing files**, over proposing edits. A repository's own settings are never overwritten.
- **Blocked merge: explain, link and recheck on visit**, over polling and auto-merge. No background work, and nothing merges without a click.
- **`/setup`: delete the page, `feanor_session` and the route**, over keeping a redirect. The product isn't launched, so no old address needs one. One flow, one session.
- **Remove: unlink plus a link to GitHub's installation settings**, over unlink only. GitHub doesn't let an App remove itself from a repository, so a link is the most the console can do.
- **Relay URL: a `relay-url` workflow input written by the setup PR**, over setting a variable through the API (that needs Variables write). The existing variable wins, so configured repositories don't change.
- **Who: installation access plus repository admin**, over installation access alone, because merging and setting secrets act as the App.
- **Permissions check against a fixed list, including Pull request review** (JOP-48's relay route).
- **Linear: one repository per team or project, and moving a link needs confirmation.**
- **Linear identity: Connect Linear with user OAuth, stored in the console session**, over listing every installed workspace (that would show other organisations' teams).
- **Resume from live data**, with no stored wizard state.
- **Three delivery steps** (see Delivery).

## Assumptions
- "Delete the secret on remove" (asked in question 5, not answered): **not offered**. Removing a project never touches the repository.
- Connect Linear uses a Linear user OAuth (`actor=user`, `read`) on the existing Linear app, at `/console/auth/linear/callback`. It needs that callback URL added to the Linear app.
- **Mark done** for the secret lives in the browser's `localStorage`, not D1, so it is per browser.
- Merge method: squash if the repository allows it, else merge, else rebase.
- The setup PR is found by its head branch prefix `feanor/setup-`. When several are open, the newest is used.
- Remove deletes links only in the session's Linear org, and is admin-only, like Add.
- The relay URL written into the caller is the origin of the request that opens the pull request.
- Secrets read is treated as part of the optional Secrets permission. GitHub's "Secrets" permission is one setting with read or write.
- `libsodium-wrappers` is loaded lazily on the Add project page only, so the rest of the console's bundle doesn't grow.

## Out of scope
- The once-only setup: creating the GitHub and Linear apps and deploying the Worker.
- Organisation-level secrets and environment secrets.
- Auto-merge, polling, or waiting for checks.
- Removing files, workflows or secrets from a repository on remove, and removing the repository from the installation (GitHub's page does that).
- Editing an existing `factory.yaml` or caller workflow.
- Migrating repositories that set `FEANOR_RELAY_URL` as a variable.

## Validation
- **Relay tests** (`projects.test.ts`, `setup-pr.test.ts`, `github-install.test.ts`, with the fakes in `testing.ts`):
  - `canManage`: 404 without installation access, 404 without admin, allowed with both.
  - Permission gaps: missing Issues write is reported, missing Secrets is optional, and a missing Pull request review event is reported.
  - Link: the upsert, a move without `confirm` returns 409 naming the other repository, and a move with `confirm` works. Unlink deletes only the session org's rows.
  - Setup PR: the files are added only when missing, the caller's `relay-url` is filled in, existing files are returned read-only, `mergeable_state` and branch rules map to blockers, and a 405 merge response becomes a step error.
  - Secret: only allowed names, a value that isn't base64 or is too short returns 400, the body forwarded to GitHub equals the request's `{encrypted_value, key_id}`, nothing is written to D1, and a spy on `console.log` and `console.error` never sees `encrypted_value` or the body.
  - no response sets `feanor_session`, and the install callbacks end at `/#/add`.
- **Workflow:** `relay-url` reaches `FEANOR_RELAY_URL` when the variable is unset, and the variable wins when it's set. Check this with a test run on a scratch repository, or with `actionlint` plus a reviewed expression.
- **Console tests:** `route.test.ts` covers `#/add` and `#/add/o/n`. `seal.test.ts` seals with a generated key pair and opens with `crypto_box_seal_open` to get the value back, checks the output differs from the input, and checks that the request body the client builds has no plain value.
- **Fixtures** check that the secret route never receives a field other than `name`, `encrypted_value` and `key_id`.
- The Checks in `AGENTS.md` pass.
- **Screenshots** from `pnpm fixtures` and `pnpm dev`: a new repository at each step, a repository with existing `.factory/`, a blocked merge, the command fallback without Secrets permission, the done state, and the remove confirmation.
- **End to end** on the real Worker: a repository with nothing reaches a working mention with no page other than GitHub's "add repositories" page.

## Delivery
1. **Relay API and workflow input.** `projects.ts` and the `/api/projects/*` routes, `setup-pr.ts` (state and merge), `installationInfo` and the permissions check, the secret key and set routes, Connect Linear, the `relay-url` input in `factory.yml` and the caller template, with the relay tests. `/setup` stays as it is. Verify with the relay tests and the Checks.
2. **Console flow.** `#/add` route, `AddProject.tsx`, `seal.ts` with `libsodium-wrappers`, the API clients, the fixtures, the console tests and screenshots. Verify with the console tests, the fixtures screenshots, and a real run on a scratch repository.
3. **Retire `/setup` and the docs.** Delete the page and the route and `feanor_session`, send the install callbacks to `/#/add`, update the README and the JOP-57 setup docs, and point `console-all-repositories.md` at this spec. Verify with the relay tests, and the end-to-end check.
