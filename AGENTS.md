# Agent guidance

## Checks

Run these before pushing. CI (`.github/workflows/ci.yml`) runs the same ones on pull requests.

```bash
pnpm install --dir .factory/runner --no-lockfile
pnpm --dir .factory/runner typecheck
node --test .factory/runner/*.test.ts
node --test .factory/relay/src/*.test.js
pnpm install --dir console --frozen-lockfile
pnpm --dir console build   # typecheck and build
pnpm --dir console test
```

Pass the test files, not the folders: Node 22 reads a folder path as a file.

## TypeScript

The runner (`.factory/runner/`) and `.factory/migrate.ts` are strict TypeScript. Node 22 runs the `.ts` files directly by stripping types, so there is no build step and no `dist/`. `tsc` only checks them, with the shared settings in `.factory/tsconfig.base.json`. The relay is still JavaScript and imports the runner's `.ts` files.

- **Erasable syntax only:** no `enum`, `namespace` or parameter properties. Relative imports name the `.ts` file. `tsc` enforces both.
- **No `any`:** outside data is `unknown` until a schema parses it. A cast (`as`) needs a one-line comment saying why it is safe.
- **Check every boundary with zod:** the event file, `gh api` and relay responses, `claude`'s result line and result block, parsed `factory.yaml` and frontmatter, and the stored task state. Use `parse(schema, data, source)` from `schemas/parse.ts`: it throws a `SchemaError` naming the source and each failing path. Schemas use `z.looseObject`, declare only the fields the code reads, and keep a field optional when the code treats it as optional.
- **Types live in their own files:** schemas for outside data in `schemas/`, one file per source, each exporting the schema and `export type X = z.infer<typeof X>`. Internal types (definitions, option bags, test fakes) go in `types/`. Logic files import them with `import type`.

## Console

`console/` is the web console (Vite, React, Tailwind). Its API is the relay Worker's `/api` routes (`.factory/relay/src/api.js`). Run it with `pnpm fixtures` and `pnpm dev` in `console/` for seeded data, or see `console/README.md` for the real repo.

### shadcn/ui

The console uses shadcn/ui (`console/components.json`).

- **Docs:** read the current docs, not memory. If `ui.shadcn.com` can't be fetched, read the same pages from the source in [`shadcn-ui/ui`](https://github.com/shadcn-ui/ui/tree/main/apps/v4/content/docs) under `apps/v4/content/docs/`, as raw files: `https://raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/content/docs/<path>.mdx`. For example `installation/vite`, `(root)/components-json`, `(root)/theming`, `(root)/tailwind-v4`, `components/radix/sidebar`, `components/radix/chart`, `registry/getting-started` and `changelog/`. `npx shadcn@latest docs <component>` prints a component's docs.
- **`cn`:** components import `cn` from the [`cn`](https://github.com/shadcn-ui/cn) package, shadcn's own replacement for `clsx` + `tailwind-merge` (changelog `2026-09-cn`). `src/lib/utils.ts` re-exports it (`export { cn } from "cn"`). Keep it when the CLI adds it; don't revert to `clsx` + `tailwind-merge`. `npx shadcn@latest migrate cn` moves older code over.
