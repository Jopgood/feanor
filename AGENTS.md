# Agent guidance

## Checks

Run these before pushing. CI (`.github/workflows/ci.yml`) runs the same ones on pull requests.

```bash
pnpm install --dir .factory/runner --no-lockfile
node --test .factory/runner/*.test.mjs
node --test .factory/relay/src/*.test.js
pnpm install --dir console --frozen-lockfile
pnpm --dir console build   # typecheck and build
pnpm --dir console test
```

Pass the test files, not the folders: Node 22 reads a folder path as a file.

## Console

`console/` is the web console (Vite, React, Tailwind). Its API is the relay Worker's `/api` routes (`.factory/relay/src/api.js`). Run it with `pnpm fixtures` and `pnpm dev` in `console/` for seeded data, or see `console/README.md` for the real repo.
