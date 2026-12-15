# Console state: path routing, nuqs for the address and zustand for preferences

Part of JOP-134. Approved answers: the requester accepted every recommendation in the interview (December 2026).

## Summary
The console keeps state in three places, and that split stays: server data in TanStack Query, filters in the address, and preferences in localStorage. Two parts of it are custom today. The console routes by hash (`#/all/activity?level=error`), so the Activity view wrote its own address adapter (`createHashStore`), and localStorage is written by a hook with SSR logic (it shows the default for one frame) and by direct calls. This change moves the console to path routing so the upstream nuqs adapter fits, and puts every preference behind one zustand store with `persist`, checked with zod on read.

## Behavior

### Routing
1. The console's addresses are paths:

   | Address | Page |
   | --- | --- |
   | `/all` | All repositories, tasks |
   | `/all/activity` | All repositories, activity |
   | `/add` | Add a project |
   | `/add/owner/name` | Add a project, one repository |
   | `/r/owner/name` and `/r/owner/name/<view>` | One repository's view (`tasks`, `activity`, `blueprint`, `automations`, `runs`); no view means `tasks` |
   | `/r/owner/name/tasks/9` | A task |

2. A bare `/` is replaced (`history.replaceState`) with `/all`.
3. A path the console doesn't recognise (`/foo`, `/r/owner`, `/r/owner/name/nope`, `/all/x`) shows "Not found or no access" and the address stays as it is. A recognised repository the user can't see shows the same page, as today.
4. Moving between views adds one history entry. Back and forward move between views and re-render the page from the address.
5. Links have real `href`s with the path. A plain left click is handled in the page (`pushState`, no reload). Cmd, Ctrl, Shift or middle click, and a link with `target`, are left to the browser, so "open in new tab" and "Copy link" work.
6. Reloading any address, or opening it in a new tab, opens the same page (the relay's SPA fallback serves `index.html`).
7. Signed out, opening any console path goes through sign-in and comes back to the same path and query (the relay sends `next=pathname+search`; `safeIn` already accepts these paths).
8. **Old hash links.** At startup, before the first render, an address with a `#/…` hash is replaced (`replaceState`, no history entry) with its path:
   - `#/all` → `/all`, `#/all/activity?q` → `/all/activity?q`
   - `#/add` → `/add`, `#/add/owner/name` → `/add/owner/name`
   - `#/owner/name/…` → `/r/owner/name/…`
   - the query after `?` in the hash is kept, so old filtered activity links open with their filters;
   - a hash that isn't `#/…` (for example an old `#tasks`) or that doesn't parse goes to `/all`.
   The rewrite stays with no removal date.
9. The relay's own redirects and messages use paths: Add a project is `/add` (`console-auth.ts`, `github-install.ts`, the "team isn't linked" message in `linear-agent.ts`).
10. The manifest's `start_url` and `scope` (`/`) still work: `/` becomes `/all`. The manifest and icons are still served without a session.

### Address state (nuqs)
11. The Activity view's filters are in the query part of the path (`/all/activity?level=error&at=…`), through the upstream `data-table-nuqs` adapter, with `history: "replace"`: changing filters never adds a history entry.
12. A copied Activity address opens the same filters, and they survive a reload.
13. `live` is in the address, as upstream. The page cursor (`cursor`, `direction`) isn't.
14. The stored Live or Refresh every choice applies only when the address doesn't set `live` and has no time range (`at`). An address with `live` keeps its value.
15. Input filters use `field.string()` with a null default, so an empty input isn't written to the address.
16. Switching repository from the switcher on the Activity view keeps the filters, minus `repo` (as `switchTo` does today). Other views drop the query.

### Preferences (zustand)
17. One zustand store with `persist` over localStorage, under the key `feanor:preferences`, `version: 1`, holds:
    - column order and visibility, per table ID;
    - whether the filter panel is open, per table ID;
    - recent searches in the filter command, per table ID;
    - the Live or Refresh every choice;
    - secret marks ("Mark done" for the Claude secret), per repository, lower-cased.
18. The store reads localStorage synchronously when it is created, so the first render already shows stored preferences: no flash of the defaults.
19. `merge` parses each field of the stored state with zod on its own. A field that fails goes back to its default, the rest keep their stored values, and one `console.warn` names the failing field. Nothing is shown to the user. Stored JSON that doesn't parse at all, or a missing key, gives the defaults.
20. `migrate` exists for later versions; version 1 has nothing to migrate.
21. **Import of today's keys.** On the first load where `feanor:preferences` doesn't exist, the store reads the old keys, parses them with the same schemas, keeps what parses, writes the new key, and deletes the old keys: `data-table-visibility-<id>`, `data-table-column-order-<id>`, `data-table-command-<id>`, `data-table-controls` (becomes the `activity` table's panel state), `feanor.activity.refresh`, and `feanor:secret-done:<repo>`. A value that doesn't parse is dropped. On every later load the old keys are not read.
22. Table IDs: both Activity views (all repositories and one repository) share the table ID `activity`: one column layout, one filter panel state and one search history.
23. Several tabs: a `storage` event for `feanor:preferences` calls `persist.rehydrate()`, so a change in one tab shows in the others and a stale tab doesn't overwrite it.
24. When localStorage throws (private mode, quota), preferences work for the session in memory and nothing is shown.
25. No `localStorage` call remains outside the store's file.

## Technical design

### Routing (`console/src/lib/route.ts`, `console/src/hooks/use-route.ts`)
> Replaced by TanStack Router: `specs/console-router.md` describes how the console routes now. The addresses above are unchanged.

- `parseHash` becomes `parsePath(pathname, search)`, returning `Route | null` (null for `/`, which becomes `/all`). `formatHash` becomes `formatPath(route)`. The `Route` type keeps its shape, including `query` for the activity view, so the views change only their import.
- New pure `fromHash(hash: string): string | null`: the path for an old `#/…` address, or null when there is no hash. Tests cover each row of behavior 8.
- `switchTo` returns a path.
- `use-route.ts`: `useRoute` reads `location.pathname` and `location.search` and listens for `popstate`, plus a small in-module event that `go()` fires after `pushState` (`pushState` doesn't fire `popstate`). The Activity view's query is owned by nuqs, so `useRoute` doesn't need to follow filter changes.
- `go(path)` calls `history.pushState` and notifies. A `navigate(event, href)` helper (or a small `<Link>` in `components/app/`) handles plain left clicks per behavior 5. The callers of `formatHash` change to `formatPath` and use it: `App.tsx`, `AppSidebar.tsx`, `RepoSwitcher.tsx`, `AllRepos.tsx`, `AddProject.tsx`, `RepoList.tsx`, `NotFound.tsx`, `DoneStep.tsx`, `activity-links.ts`.
- `main.tsx`: before `createRoot`, run `fromHash(location.hash)` and `replaceState` when it returns a path.

### Address state (nuqs)
- Add `nuqs` (2.10.x) to the console. Wrap the root in `NuqsAdapter` from `nuqs/adapters/react`.
- Add the upstream `data-table-nuqs` block with `npx shadcn@latest add @data-table-filters/data-table-nuqs` (the registry is in `components.json`), configured with `history: "replace"`.
- `views/Activity.tsx` uses the nuqs adapter in place of `createHashStore`. `live` is no longer in `LOCAL_KEYS`. `cursor` and `direction` stay out of the schema the adapter writes.
- Delete `createHashStore`, `browserHash`, `HashLocation` and their tests from `activity-store.ts`. `formatQuery`, `parseQuery` and `schemaDefaults` stay if `use-activity-table.tsx` still needs them to build the API request; move them to a file named for that (for example `activity-query.ts`) with their tests.
- `use-refresh-every.ts` reads whether a time range is set from the filter state (`useFilterState`), not from `window.location.hash`.
- Tests that render with the adapter use `nuqs/adapters/testing`.

### Preferences (zustand)
- Add `zustand` to the console.
- `src/lib/preferences.ts`: the store (`create` + `persist` with `createJSONStorage(() => localStorage)`, `name: "feanor:preferences"`, `version: 1`, `migrate`, `merge`), its actions, and the one-time import (behavior 21). It is the only file that touches `localStorage`.
- `src/lib/schemas/preferences.ts`: the zod schemas for each field (`z.looseObject` for the stored object), with `export type Preferences = z.infer<…>`.
- Shape (version 1):
  ```ts
  {
    tables: Record<string, { order?: string[]; visibility?: Record<string, boolean>; controls?: boolean; searches?: string[] }>;
    refresh: RefreshChoice;            // from activity-refresh.ts
    secretDone: Record<string, true>;  // lower-cased owner/name
  }
  ```
- `hooks/use-local-storage.ts` keeps its signature `useLocalStorage<T>(key, initialValue)` and is backed by the store: it maps the keys from `lib/constants/local-storage.ts` to a table and a field, reads synchronously, and writes through an action. The vendored blocks (`controls.tsx`, `data-table-infinite.tsx`, `data-table-filter-command/index.tsx`) don't change, except that `CONTROLS_KEY` becomes `getControlsKey(tableId)` with the per-table ID. A key the map doesn't know throws in development, so a new block can't write past the store.
- `use-refresh-every.ts` and `activity-refresh.ts` read and write `refresh` through the store; `REFRESH_KEY` and `readChoice` move to the import.
- `secret-mark.ts` keeps `readSecretMark` and `writeSecretMark`, backed by the store.
- `preferences.ts` subscribes to `storage` for its key and calls `persist.rehydrate()`.
- The store's logic (`merge`, the import, `migrate`) is plain functions over an injected `Storage`, tested with `node --test` without a browser.

### Relay
- `github-install.ts`: `ADD_PROJECT = "/add"`. `console-auth.ts`: `ADD = "/add"`. `linear-agent.ts`: the message links `${origin}/add`. Update the relay tests that assert these.
- No route changes in `index.ts`: `/all`, `/add` and `/r/` fall to `serveConsole`, and no Worker route starts with them. Add a test that `/all`, `/add/o/n` and `/r/o/n/activity` reach `serveConsole` and that `isPublicAsset` is unchanged.

### Docs
- `AGENTS.md`, Console section: a short note on where state goes (server data in TanStack Query; filters in the address through nuqs and the BYOS store; preferences in the zustand store in `src/lib/preferences.ts`; server data never in the store or the address; no `localStorage` outside the store).
- `console/README.md` and the root `README.md`: the new paths, `/add` in place of `#/add`, and the preferences store in place of "kept in `localStorage`".

## Decisions
- **Address scheme: `/r/owner/name` over `/repos/owner/name`.** Short, and it can't clash with a relay route or an owner named `api`. `/all` and `/add` stay top-level, so `all`, `add` and `r` can't be read as owners.
- **No router library.** `useRoute` over the History API is a small change to today's hook. TanStack Router would be reworked again by JOP-127, which moves every view.
- **Keep the `#/…` rewrite with no removal date.** Links in Linear never expire, and the rewrite is a small tested function.
- **Unknown paths stay and show "Not found or no access"**, as an unknown hash does today.
- **One key, `feanor:preferences`, version 1.** One `persist` store, one schema, one place to migrate.
- **Import today's keys once, then delete them,** so nobody loses column layouts, the Live choice or the secret marks.
- **One `activity` table for both Activity views.** The columns are the same; one layout is less surprising than two.
- **Sync tabs with `storage` + `rehydrate()`** over last write wins, since `persist` writes the whole store.
- **Bad data resets per field,** with a console warning, so one bad field doesn't wipe the rest.
- **Two pull requests.** Routing and nuqs ship and can be checked on their own; the store is independent of them.
- From the issue: nuqs over a custom hash adapter; zustand only for preferences (no BYOS zustand adapter); `live` in the address, the cursor out; `use-refresh-every` reads the time range from the filter state.

## Assumptions
- `/r/owner/name` with no view opens `tasks`, as `#/owner/name` does today.
- A hash that isn't `#/…`, or doesn't parse, goes to `/all` rather than to the not-found page, as the bare address does today.
- The rewrite runs once in `main.tsx` before the first render, not on later `hashchange` events: links inside the console are paths.
- The stored Live choice also doesn't apply when the address has a time range (`at`), as today, since Live clears a range.
- The dev server needs no change: Vite's dev server already falls back to `index.html` for unknown paths.
- `useLocalStorage` throws in development for an unknown key, rather than writing it to a catch-all field.

## Out of scope
- Moving views onto TanStack Query and the task Activity tab (JOP-127).
- New views or new preferences.
- The BYOS zustand adapter, and any router library.
- Changes to the relay's routes or the sign-in flow beyond the Add a project links.
- Removing the `#/…` rewrite.

## Validation
- **Routing (`route.test.ts`):** `parsePath` and `formatPath` round-trip every row of behavior 1; unknown paths give `unknown`; `/` gives null; `fromHash` covers each case of behavior 8, filters included; `switchTo` returns paths and drops `repo`.
- **Relay tests:** the Add a project redirects and the Linear message use `/add`; `/all`, `/add/o/n`, `/r/o/n/activity` reach `serveConsole` (signed out: redirect to sign-in with `next` set to the path and query; `safeIn` accepts it); the manifest and icons stay public.
- **nuqs:** a test with `nuqs/adapters/testing` that setting a filter writes the query with `history: "replace"`, an empty input filter writes nothing, and `cursor` is never written.
- **Preferences (`preferences.test.ts`, over a fake `Storage`):** defaults with no key; a stored value is read synchronously; a bad field resets alone and warns; the import moves each old key and deletes them, and doesn't run when the new key exists; `migrate` is called with the stored version; secret marks are case-insensitive.
- **No direct calls:** `grep -rn localStorage console/src --include='*.ts' --include='*.tsx'` matches only `src/lib/preferences.ts` (and comments in it).
- **By hand with `pnpm fixtures` and `pnpm dev`** (screenshots in the pull request): open `/`, see `/all`; open `/#/o/n/activity?level=error`, see `/r/o/n/activity?level=error` filtered; change filters three times, Back leaves the view; reload keeps filters; reorder a column, reload, no flash; change Refresh every in one tab, see it in another.
- The checks in AGENTS.md pass.

## Delivery
1. **Path routing and nuqs.** `parsePath`, `formatPath`, `fromHash` and the History API `useRoute`/`go` with link handling; every view's links; the startup rewrite; the relay's `/add` redirects and message; the nuqs adapter at the root and the `data-table-nuqs` block on the Activity view with `history: "replace"`; `live` in the address; `use-refresh-every` reading the range from the filter state; deletion of `createHashStore` and its tests; README and `console/README.md` paths. Verified by behaviors 1–16 and their tests.
2. **The preferences store.** `zustand`, `src/lib/preferences.ts` and its schemas; `useLocalStorage` backed by it; per-table controls key; the Live or Refresh every choice and secret marks moved to it; the one-time import; tab sync; the AGENTS.md note and the `console/README.md` line on preferences. Verified by behaviors 17–25 and their tests.
