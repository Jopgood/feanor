# Ship the factory as a versioned reusable workflow

## Summary
Today the setup pull request copies Feanor's workflow, runner, stages, workers, skills and automations into each repository, so every fix must be re-applied by hand everywhere. Instead, Feanor's machinery lives in `Jopgood/feanor` under version tags, and a repository holds a short `factory.yml` that calls it, plus only its own `factory.yaml` and overrides. Moving a tag upgrades every repository on it. Delivery changes; what the factory does does not.

## Behavior
1. `.github/workflows/factory.yml` in Feanor becomes a reusable workflow (`on: workflow_call`) holding the `stop` and `run` jobs. A repository's `factory.yml` is a caller:
   - triggers: `issues: [labeled]`, `issue_comment: [created]`, `repository_dispatch` with no `types:` list, `workflow_dispatch`;
   - `run-name` (the console's Runs table reads it), `permissions` (`actions`, `contents`, `issues`, `pull-requests` write; `id-token: write`);
   - one job: `uses: Jopgood/feanor/.github/workflows/factory.yml@v1` with `secrets: inherit`.
2. The reusable workflow checks out the calling repository at the workspace root (as now) and `Jopgood/feanor` at `job.workflow_sha` into `.feanor/`. The runner runs from `.feanor/.factory/runner/`. `.feanor/` is added to `.git/info/exclude` so workers never commit it.
3. Definition files resolve from the repository's `.factory/` first, then Feanor's `.factory/` at the same version. This applies to `stages/`, `workers/`, `skills/`, `automations/` and any `prompt.file`/`file:` path in `factory.yaml`. A repository file with the same path as a default replaces it entirely. No partial merge.
4. Blueprint: the repository's `factory.yaml` is merged over Feanor's default `factory.yaml` per top-level key (`name`, `alias`, `repositories`, `agentDefaults`, `blueprint`, ...). The repository's key wins whole. If the repository omits `blueprint`, it gets Feanor's. A repository with no `factory.yaml` still fails with a clear error, because `repositories` and `name` are required.
5. The worker prompt no longer says skills and stages live only in the repository's `.factory/`. It names both roots as absolute paths and says the repository's wins.
6. When Feanor runs on itself, both roots are the same directory. `Jopgood/feanor` calls `./.github/workflows/factory.yml`, so changes are tested before tagging. In that case the second checkout is skipped.
7. `concurrency` is set per job in the reusable workflow with the same groups as today: one task per issue, and `console-stop` in its own group. The `run` job's `if` pre-filter stays in the reusable workflow.
8. Releases: every release gets a fixed tag (`v1.2.0`) and GitHub release notes. The floating `v1` tag is moved to it by hand with `gh`. Rollback is moving `v1` back. A breaking change gets `v2` and notes saying what to change in callers.
9. The setup pull request (`openTemplatePr`) adds only `.github/workflows/factory.yml` (the caller, pinned to the current major) and `.factory/factory.yaml` (name, alias, `repositories:` pointing at the linked repository). It skips any path that already exists on the default branch, never overwriting. If everything exists, it reports that and opens no pull request.
10. Migration script (`.factory/migrate.mjs`, run per repository by the builder or maintainer): given a repository checkout and a Feanor tag, it deletes `.factory/` files byte-identical to Feanor's at that tag, keeps `factory.yaml`, changed files and extra files, writes the slim `factory.yml`, and prints a warning for each kept file that differs from a default. It then opens a draft pull request.
11. README explains the layout, versions, overrides, upgrading and releasing.

## Technical design
- `.github/workflows/factory.yml`: `on: workflow_call`; both jobs gain a second `actions/checkout` of `Jopgood/feanor` (sparse: `.factory` minus `relay/`) at `job.workflow_sha`; the runner path becomes `.feanor/.factory/runner/`. Keep the "Choose pnpm" step, now editing the checked-out runner's `package.json`. Install the runner's dependencies in `.feanor/`.
- New `.github/workflows/factory.yml` for the caller is a template file (for example `.factory/templates/factory-caller.yml`) read by setup; Feanor's own caller is a separate local-path file (for example `.github/workflows/factory-self.yml`).
- `.factory/runner/run-stage.mjs`: replace the single `FACTORY_DIR` with `repoDir` (`$GITHUB_WORKSPACE/.factory`, falling back to cwd) and `defaultsDir` (the runner's parent). `loadFactory()` reads through a `resolve(path)` that tries `repoDir` then `defaultsDir`, and merges the two `factory.yaml` files per top-level key. Update the worker prompt line at `run-stage.mjs:303`. Same two-root lookup wherever other runner modules read `.factory/` files.
- `.factory/relay/src/setup.js`: `wanted()` and `openTemplatePr` shrink to the two files; list the target's existing `.factory/` and `factory.yml` first and skip them. `pointAt` stays, applied to a starter `factory.yaml` template.
- `.factory/migrate.mjs`: described in behavior 10, with unit tests for the compare/delete/keep logic.
- `README.md`: sections on versions, upgrading and releasing.
- No relay `/runner/*` change: the OIDC `repository` claim stays the caller.

## Decisions
- **Blueprint merge per top-level key, not replace** (answered): replacing would make every repository carry the full blueprint again, which is what this removes. Per-stage override is not needed; a repository can redefine the whole `blueprint`.
- **Triggers** (answered): `workflow_dispatch` is added and `repository_dispatch` is open, so a new dispatch type needs no edit in every repository. The runner already filters on the action.
- **Releases** (answered): fixed tags plus a hand-moved `v1`; a release workflow is later work.
- **Migration** (answered): a one-off script, not an upgrade mode in the setup page.
- **Runner checkout in `.feanor/` inside the workspace**, over a path outside it: `actions/checkout` only writes inside the workspace. Excluded through `.git/info/exclude`.
- **Whole-file override** for stages, workers, skills and automations: simpler to explain than patches.

## Assumptions
- Feanor calls its own workflow by local path, and its `.factory/` is the source of the defaults.
- The relay does not check `job_workflow_ref` here. That hardening is a follow-up.
- A repository file with a default's path replaces it entirely.
- Job-level `concurrency` in the called workflow keeps one task per issue. The builder must verify this on a live run (two comments on one issue queue, not cancel). If it does not hold, the caller must carry the `concurrency` block and the spec and template change accordingly.
- `run-name` and `permissions` stay in the caller because a called workflow cannot set them for the run.
- `job.workflow_sha` is available to the checkout `ref`. If not, `github.job_workflow_sha` is the fallback.

## Out of scope
- Changing what the factory does.
- Any label poll or `schedule` trigger (already removed).
- A release workflow that moves `v1` automatically.
- `job_workflow_ref` checking in the relay.
- Partial merging of stage, worker or skill files, or per-stage blueprint overrides.
- An "upgrade" mode in the setup page.

## Validation
- Unit tests in `run-stage.test.mjs`: two-root resolution (repo wins, falls back, same dir both roots), blueprint merge (repo `name` kept, default `blueprint` used, repo `blueprint` replaces).
- Relay test in `.factory/relay/src/`: setup opens a pull request with only the two files, skips existing ones, and opens none when all exist.
- `migrate.mjs` tests: identical files deleted, changed and extra files kept and warned, `factory.yaml` untouched.
- `workflow.test.mjs`: reusable workflow shape (`workflow_call`, second checkout, concurrency groups).
- The AGENTS.md checks pass.
- End to end: Feanor's own `factory-self.yml` run completes a task through the hosted relay. A run from a throwaway repository set up from scratch (caller plus `factory.yaml` only) does the same. Two events on one issue queue.
- After migration, `marky` keeps its name, and a fix merged in Feanor and `v1` moved reaches it with no change to it.

## Delivery
1. **Runner layering and blueprint merge.** Two-root resolution, the per-key blueprint merge, the worker prompt text and their tests. Both roots are the same directory today, so nothing changes for current repositories.
2. **Reusable workflow, self-call and release docs.** Convert `factory.yml` to `workflow_call` with the second checkout, add Feanor's own caller, check concurrency on a live run, document versions and releasing in the README, and cut `v1`.
3. **Slim setup and migration.** Shrink the setup pull request and add the no-overwrite guard, add `migrate.mjs`, and document upgrading. Then migrate `feanor-test`, `marky` and `feanor` (draft pull requests, one each).
