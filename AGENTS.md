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

### shadcn/ui

The console uses shadcn/ui (`console/components.json`).

- **Docs:** read the current docs, not memory. If `ui.shadcn.com` can't be fetched, read the same pages from the source in [`shadcn-ui/ui`](https://github.com/shadcn-ui/ui/tree/main/apps/v4/content/docs) under `apps/v4/content/docs/`, as raw files: `https://raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/content/docs/<path>.mdx`. For example `installation/vite`, `(root)/components-json`, `(root)/theming`, `(root)/tailwind-v4`, `components/radix/sidebar`, `components/radix/chart`, `registry/getting-started` and `changelog/`. `npx shadcn@latest docs <component>` prints a component's docs.
- **`cn`:** components import `cn` from the [`cn`](https://github.com/shadcn-ui/cn) package, shadcn's own replacement for `clsx` + `tailwind-merge` (changelog `2026-09-cn`). `src/lib/utils.ts` re-exports it (`export { cn } from "cn"`). Keep it when the CLI adds it; don't revert to `clsx` + `tailwind-merge`. `npx shadcn@latest migrate cn` moves older code over.
