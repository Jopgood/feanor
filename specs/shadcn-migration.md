# Migrate the console to real shadcn/ui, with a Feanor design system

## Summary
The console looks like shadcn but is hand-written: no `components.json`, no Radix or Base UI, and every primitive lives in `console/src/components/ui.tsx`. This work initialises shadcn in `console/`, replaces the look-alikes with registry components, themes through CSS variables, and gives the console its own identity: shadcn's black and white, with a monospace "factory blueprint" feel. The last step publishes that identity as a shadcn `registry:style`, so it can be reused.

## Behavior
1. `console/components.json` exists, and `npx shadcn@latest info` in `console/` reports a valid Vite + Tailwind v4 project with the `@/` alias.
2. Every primitive used by a view comes from the shadcn registry into `console/src/components/ui/` (button, input, textarea, badge, card, tabs, table, separator, scroll-area, tooltip, sheet, skeleton, sidebar, chart). `console/src/components/ui.tsx` is deleted once nothing imports it.
3. `status.tsx` keeps only Feanor-specific pieces: the status maps and `StatusBadge`/`RunBadge`, built on shadcn `Badge` with variants for amber, blue, green, red and grey. Colours are unchanged.
4. Colours, radius and fonts are CSS variables in `index.css` (`:root` and `@theme inline`), per the shadcn theming docs. No hard-coded hex in components, except the status colours, which become tokens (`--status-amber`, and so on).
5. The four views (Tasks, Blueprint, Automations, Runs) and `#hash` routing keep working with the same data and actions. Behavior from `specs/feanor-console.md` is unchanged: polling, the offline indicator, the gate box, retry and stop, and the reply draft kept across polls.
6. Navigation is the shadcn `Sidebar` (collapsible to icons, `Sheet` on narrow screens), with a repo switcher header, a "Factory" group (Tasks, Blueprint, Automations, Runs), a user footer, and the waiting count as a badge on Tasks. The collapsed state persists across reloads.
7. Blueprint feel, applied deliberately:
   - Geist Mono for labels, numbers, IDs, statuses and nav captions. Geist Sans for body text.
   - Numbered mono section headers (`01 STAGES`, `02 WORKERS`).
   - Thin rules with tick marks.
   - A faint dotted or grid background on page headers and empty states only, never behind tables or the thread.
   - `[ fig. N ]` captions on charts and on the Blueprint stage diagram.
   - Radius about 2 to 4px.
8. Charts use the shadcn `chart` component (Recharts):
   - Runs: a run-outcome bar chart over the last 50 runs (one bar per run, coloured by status, in run order) and a duration sparkline.
   - Tasks: a status-count row (Waiting, Running, Failed, Done) above the list. Clicking a count selects the matching tab.
   - Empty data renders an empty-state message, not a broken chart.
9. All of it works with `pnpm fixtures` and `pnpm dev`. Keyboard use works (sidebar toggle, tabs, dialogs), and focus rings are visible.
10. Final step: `console/registry.json` defines a `registry:style` item (`feanor`) with the theme tokens, fonts, and Feanor-specific items (`status-badge`, `section-header`, `figure-caption`, `blueprint-surface`). `shadcn build` produces `public/r/*.json`, and `shadcn add` of the style into a scratch Vite project works.

## Technical design
- **Versions checked:** shadcn CLI 4.23.1. `init` takes `--base radix|base|aria`, `--preset`, `--template vite`. `apply --only theme,font` re-applies a preset. `preset resolve` reads a project's config. `build [registry]` writes registry JSON. `docs` and `view` print component docs and sources. TypeScript is 7 and Vite is 8, so the builder must confirm that the generated files typecheck.
- **Step 1:** `npx shadcn@latest init --base radix --template vite` in `console/`. Choose neutral base colour, CSS variables on, `lucide` icons. Review the diff: it must not overwrite the Geist fonts or the `@` alias. Add components with `npx shadcn@latest add <names>`, using `view` and `docs` for usage. Rewrite `index.css` as shadcn's token layout (`:root`, `@theme inline`, `@layer base`), keeping the `.md` markdown styles. Migrate `Tasks.tsx` first, then the other views.
- **Step 2:** add `sidebar`, replace the hand-rolled shell in `App.tsx` with `SidebarProvider`, `Sidebar`, `SidebarInset`. Keep hash routing. The waiting count uses the existing task data.
- **Step 3:** add `src/components/blueprint/` (`SectionHeader`, `FigCaption`, `GridBackdrop`) and the chart components under `src/components/charts/`. Chart data helpers go in `src/lib/` as pure functions with node tests (status counts, last-50 outcome series).
- **Step 4:** `console/registry.json` and `console/registry/` sources, `pnpm registry:build` script, output to `console/public/r/`. The console consumes its own style through the same tokens, so there is no duplicate.
- **Docs used:** installation/vite, components-json, theming, tailwind-v4, sidebar, charts, registry (getting-started, examples: `registry:style`), changelog (shadcn/create, preset commands, CLI v4), and the CLI `--help` output. Where the docs and the CLI disagree, the CLI wins and the builder notes it in the pull request. The MCP server is unavailable on the runner, and `docs`/`view` replace it.

## Decisions
- **Radix vs Base UI.** Radix, because it has the widest registry coverage and is shadcn's long-standing default. The CLI offers `--base base`, and Kumo uses Base UI, so this stays a recorded trade-off. Components import from `components/ui/`, so a later switch is a re-`add`, not a rewrite.
- **shadcn Sidebar vs keeping the layout.** The Sidebar, because the brief asks for proper shadcn and a Kumo-style grouped nav, and it comes with collapse and mobile handling.
- **Own `registry:style` vs only a preset.** A `registry:style`, because the request asks for a reusable design system. It goes last, so the tokens settle first.
- **No component test framework.** The console's tests cover `src/lib`, and a framework would add weight for little gain. Proof is `pnpm --dir console build` (typecheck), the `src/lib` tests (including the new pure chart helpers), and screenshots.
- **Charts from existing data.** `/api/runs` and `/api/tasks` already carry what is needed, so there is no backend change.

## Assumptions
- Radix, the Sidebar, the two chart locations, the blueprint list in behavior 7, `registry:style` last, and four pull requests were all proposed as defaults, and the requester said "yes to all defaults".
- Dark mode is out of scope. The variables are laid out so a `.dark` block can be added later.
- Base colour is `neutral`. Status colours are tokens, set to the current values.
- Chart colours use the status tokens, not shadcn's `--chart-1..5`, so charts and badges agree.
- The repo switcher is a static header showing `Jopgood/feanor` with a dropdown stub for later, because the console is single-repo.
- The registry's published URL and namespace (for example `@feanor`) are not decided. Step 4 builds files only and does not host them.

## Out of scope
- Dark mode.
- New views, new API routes, or behaviour changes to tasks, gates, retry or stop.
- Hosting the registry, and publishing to npm.
- A component test framework or visual-regression tests.
- Switching to Base UI.
- Copying the Warp, Factory or Kumo designs. They inspire the feel only.

## Validation
- Every step: `pnpm --dir console install --frozen-lockfile`, `pnpm --dir console build` and `pnpm --dir console test` pass, plus the other `AGENTS.md` checks.
- Every step: before and after screenshots of each affected view at 1440×900 from the fixtures (`pnpm fixtures`, `pnpm dev`), attached to the pull request. Behavior 5 is checked by hand in the fixtures: select a task, reply, retry, stop, switch tabs, search, and reload on a `#hash`.
- Step 1: `npx shadcn@latest info` output in the pull request, and `grep -r "components/ui\"" console/src` returns nothing.
- Step 2: the sidebar collapses, persists across reload, and shows the waiting badge. A narrow viewport shows the Sheet.
- Step 3: node tests for the chart helpers (empty, fewer than 50, mixed statuses). Screenshots of Runs and Tasks with and without data.
- Step 4: `shadcn build` succeeds. `shadcn add ./public/r/feanor.json` into a scratch Vite project produces a project that builds.

## Delivery
1. **Foundation and primitives.** `shadcn init`, `components.json`, CSS-variable theme (still the current look), registry components, `status.tsx` rebuilt on `Badge`, all four views moved off `ui.tsx` (Tasks first), and `ui.tsx` deleted. Ships a console that looks the same but is built on real shadcn.
2. **Sidebar and navigation.** The shadcn `Sidebar` shell with grouping, repo switcher, user footer, waiting badge and mobile Sheet.
3. **Blueprint feel and charts.** Mono typography, numbered headers, rules, grid backdrops, figure captions, small radii, plus the Runs and Tasks charts and their tested helpers.
4. **`registry:style` design system.** `registry.json`, the Feanor style and items, the build script, and the scratch-project install check.
