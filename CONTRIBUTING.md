# Contributing to Feanor

Thanks for helping. This page covers how to set up and what a good pull request looks like.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Security problems go through private reporting, not issues. See [SECURITY.md](SECURITY.md).
- Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Set up and run the checks

You need Node 22 and pnpm 10. The checks are the same ones CI runs, listed in [AGENTS.md](AGENTS.md):

```bash
! grep -rnE --include='*.ts' --exclude-dir=node_modules --exclude=worker-configuration.d.ts '(:[[:space:]]*any\b|\bas[[:space:]]+any\b|<[[:space:]]*any[[:space:]]*[>,]|,[[:space:]]*any[[:space:]]*>)' .factory console/fixtures   # no explicit any
pnpm install --dir .factory/runner --no-lockfile
pnpm --dir .factory/runner typecheck
node --test .factory/runner/*.test.ts
pnpm install --dir .factory/relay --frozen-lockfile
pnpm --dir .factory/relay typecheck
node --test .factory/relay/src/*.test.ts .factory/relay/src/data/*.test.ts .factory/relay/src/integrations/linear/*.test.ts
pnpm install --dir console --frozen-lockfile
pnpm --dir console build   # typechecks the console and fixtures/server.ts, then builds
pnpm --dir console test
```

To try the console without any tokens, install the runner and the relay as above, then run `pnpm fixtures` (`node fixtures/server.ts`) and `pnpm dev` in `console/`. See [console/README.md](console/README.md).

## Pull requests

- Keep each pull request to one change, with a clear title. Pull requests are squash-merged, so the title and description become the commit on `main`.
- Say what changed and how you tested it. The pull request template has the headings.
- CI (`test`) must pass before merging.
- Changes to `.github/workflows/` get extra review, because workflows run with the repository's permissions.

## The factory

Feanor builds itself: some issues and pull requests here are handled by the factory, whose commits show as `feanor[bot]`. Only maintainers can send work to it (the `factory` label and `@feanor` comments from maintainers; `@factory` also works). Contributors don't need to do anything differently.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
