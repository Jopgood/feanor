# Console routing on TanStack Router

Part of JOP-137. Approved answers: the requester accepted every recommendation in the interview (December 2026).

## Summary
The console routes with its own code: `src/lib/route.ts` parses and formats paths, `src/hooks/use-route.ts` follows the History API and handles link clicks, and `App.tsx` picks the page. This change puts the console on TanStack Router (code-based routes) with the same addresses JOP-134 set (`specs/console-state.md`, Routing), so we stop maintaining a router, and so the coming pages (JOP-127's task Activity tab, JOP-132's New task and Integrations) are built on routes. nuqs stays for the Activity filters through its `tanstack-router` adapter.

## Behavior
1. Every address opens the same page as today:

   | Address | Page |
   | --- | --- |
   | `/` | replaced (no history entry) with `/all` |
   | `/all` | All repositories, tasks |
   | `/all/activity` | All repositories, activity |
   | `/add` | Add a project |
   | `/add/owner/name` | Add a project, one repository |
   | `/r/owner/name` | replaced with `/r/owner/name/tasks` |
   | `/r/owner/name/<view>` | the view: `tasks`, `activity`, `blueprint`, `automations`, `runs` |
   | `/r/owner/name/tasks/9` | a task |

2. **Not found.** An address that matches no route (`/foo`, `/r/owner`, `/r/o/n/nope`, `/all/x`, `/r/o/n/tasks/0`, `/r/o/n/tasks/x`, `/r/o/n/runs/9`, an owner or name that isn't a GitHub name) shows today's "Not found or no access" page inside the sidebar shell. The address stays as typed.
3. **Repository access.** Under `/r/owner/name/…` the page shows Loading until the repository list arrives, then "Not found or no access" when the repository isn't in it, else the view. A repository whose calls answer 404 after the list loaded (hidden since) shows "Not found or no access" too.
4. **Repository case.** Owner and name match the list without regard to case. When the address spells the repository differently from the API (`/r/jopgood/FEANOR/runs`), it is replaced (no history entry) with the API's spelling (`/r/Jopgood/feanor/runs`), keeping the view, task number and query.
5. **Repository switcher.** Choosing a repository keeps the current view (Tasks from Add a project or a not-found page), drops the task number, and on Activity keeps the filters except `repo`. Choosing All repositories goes to `/all/activity` with the same filters from an Activity view, else `/all`. One history entry, as today.
6. **Old `#/…` links.** On `/` with a `#/…` hash, the address is replaced (no history entry) before the first page renders: `#/all…` and `#/add…` keep their path, `#/owner/name/…` moves to `/r/owner/name/…`, and the query after `?` is kept. The router then matches the result like any address; one that matches nothing shows "Not found" (today it went to `/all`). A hash that isn't `#/…` (an old `#tasks`) on `/` goes to `/all`, as a bare `/` does.
7. **Activity filters** stay in the query through nuqs, written with `history: "replace"`, so back and forward move between pages, not between filter changes. A copied or reloaded Activity address opens the same filters, spelled exactly as nuqs wrote them (the router doesn't re-encode the query).
8. Only the Activity routes keep a query. Moving to any other route drops it.
9. **Links** are the router's `Link`, with real `href`s: a plain left click moves in the page, and Cmd, Ctrl, Shift or middle click, Open in new tab and Copy link work. Selecting a task in Tasks or Runs is a typed `navigate` (one history entry).
10. Back and forward re-render the page from the address. Reloading any address, or opening it in a new tab, opens the same page (the relay's SPA fallback is unchanged).
11. Signed-out redirects keep working: the relay's `next=` path and query come back to the same page.

## Technical design
Add `@tanstack/react-router` (1.171.x). No `@tanstack/router-plugin` and no `@tanstack/zod-adapter`: zod v4 schemas go straight into `validateSearch`.

**Route tree: `src/router.tsx`** (code-based, `createRootRoute` / `createRoute` / `createRouter`, plus `declare module "@tanstack/react-router" { interface Register { router: typeof router } }`):

```
root                      component: providers + shell; notFoundComponent: NotFound in the shell; beforeLoad: the #/ rewrite
├─ /                      beforeLoad: redirect /all (replace)
├─ /all                   AllRepos tasks
├─ /all/activity          ActivityPage repo=null; validateSearch: activitySearch
├─ /add                   AddProject (lazy, as today) with repo null
├─ /add/$owner/$name      AddProject for owner/name; params.parse: GitHub names
└─ /r/$owner/$name        layout: access check, case rewrite, the repository's polls and banner, <Outlet/>; params.parse: GitHub names
   ├─ /                   beforeLoad: redirect ./tasks (replace)
   ├─ /tasks              Tasks
   ├─ /tasks/$issue       Tasks with the task open; params.parse: positive whole number → number
   ├─ /activity           ActivityPage; validateSearch: activitySearch
   ├─ /blueprint          BlueprintView
   ├─ /automations        Automations
   └─ /runs               Runs
```

- **Root route** (`component`): `QueryClientProvider`, `TooltipProvider`, `NuqsAdapter` from `nuqs/adapters/tanstack-router`, the `SidebarProvider` shell with `AppSidebar`, `SidebarInset` with `AppHeader`, and `<Outlet/>`. It polls `/api/me` and `/api/repos` as today and shares the list with its children (a small React context in `src/hooks/use-repos.ts`, until JOP-138 moves it to Query).
- **`/r/$owner/$name` layout**: what `App.tsx` does today for one repository: `visibleRepo` becomes a lookup in the layout, the four `usePoll`s, the 404 check, `actionError` and the banner, the header's search for Tasks, and the waiting count for the sidebar. It renders Loading, `NoAccess`, or `<Outlet/>` and hands the polled data to the view routes through context. The case rewrite (behavior 4) is a `navigate({ to: ".", params, search: true, replace: true })` from this layout once the list arrives.
- **Search params**: the router uses `parseSearchWith`/`stringifySearchWith` with plain strings (no JSON), so the query keeps nuqs's spelling. `activitySearch` is a `z.looseObject({})` of strings: the router only checks the shape; nuqs and the data-table schema still parse each filter. Other routes have no `validateSearch`, and links to them pass no `search`.
- **Sidebar and header**: `AppSidebar`, `RepoSwitcher` and `AppHeader` read where they are with `useMatchRoute`/`useParams({ strict: false })` instead of the `route`, `page`, `view` and `allView` props. `nav.ts` items carry their route `to`.
- **Pure helpers, tested in Node**: `src/lib/routes.ts` (plain `.ts`, no JSX) holds the logic route options call: `fromHash(hash)` → path or null (behavior 6; a string move only, no matching), `githubNames` and `issueNumber` param parsers, `switchTarget(match, target)` → `navigate` options (behavior 5), and the search parse/stringify pair. `src/lib/routes.test.ts` replaces `route.test.ts`.
- **API paths**: `projectApi` and `repoApi` move to `src/lib/api-paths.ts`; `api.ts`, `AddProject`, `PullRequestPanel`, `StepsTable` and `use-pull-request` import them from there.
- **Links**: `<a href={formatPath(…)}>` becomes `<Link to=… params=…>` in `AppSidebar`, `RepoSwitcher`, `AllRepos`, `AddProject`, `add-project/RepoList`, `DoneStep` and `NotFound`. `activity-links.ts` returns plain `href`s for a menu, so it takes a `taskHref(repo, issue)` built with `router.buildLocation` by its caller (`RowLinks`) rather than importing the router.
- **`src/main.tsx`**: renders `<RouterProvider router={router} />`. `listenForLinks`, `enableHistorySync` and the startup `#/` rewrite go.
- **Deleted**: `src/lib/route.ts`, `src/lib/route.test.ts`, `src/hooks/use-route.ts`, and `App.tsx` (its parts move to the root route, the layout and the view routes).
- **Docs**: `specs/console-state.md` Routing points at this spec for how routing is done; `console/README.md` and `AGENTS.md` (Console, State) name TanStack Router for the address, with nuqs for filters.

## Decisions
- **Code-based routes**, not file-based: about 12 routes fit one file, and code-based needs no Vite plugin, no generated `routeTree.gen.ts` to typecheck, and no file per route.
- **Case-insensitive match, then rewrite to the API's spelling**, not exact match: old links and hand-typed addresses keep working, and the params always equal the repository key the views and API calls use.
- **Keep the switcher's rules** as a typed `navigate`: they are what users have today.
- **Root `notFoundComponent` showing today's page**, not the router's default: no visible change, and the router owns the decision.
- **Access check in a layout component**, not a `beforeLoad` guard: the repository list is still `usePoll`, and a guard needs it in router context through Query, which belongs with JOP-138's query options. The layout also covers a repository hidden after the list loaded.
- **No loaders now**: JOP-138 adds them with its query options.
- **`#/` rewrite in the root `beforeLoad`, then normal matching**: one path for old and new links. An unmatched old link shows Not found rather than `/all`.
- **Router checks the Activity query's shape only** (`looseObject`), not each filter: the data-table schema already parses them, and writing every filter twice would drift.
- **`Link` for links, `buildLocation` for the menu's plain `href`s**: real `href`s for new tabs and Copy link, with no hand-built paths.

## Assumptions
- `/r/owner/name` is replaced with `/r/owner/name/tasks` (today it showed Tasks and kept the address).
- The router's search parse and stringify keep plain strings, so it never rewrites a query nuqs wrote. The default JSON serializer would re-encode values such as `"true"` or quoted strings.
- A non-`#/` hash on `/` (an old `#tasks`) still goes to `/all`, because `/` does; on other paths a hash is left alone.
- The repository list moves into a React context at the root, not into Query; JOP-138 moves it.
- Pure route logic lives in `src/lib/routes.ts` so Node tests reach it; the tree itself (`.tsx`) is checked by `tsc` and by hand.
- The Add a project bundle stays lazy (`lazyRouteComponent` or `lazy` as today); other views stay in the main bundle.

## Out of scope
- New pages or views, and any visual change.
- Route loaders, prefetching on hover, and moving `usePoll` to Query (JOP-138).
- Changing the data-table nuqs block or the filter schema.
- The relay: paths, SPA fallback and sign-in redirects are unchanged.
- Router devtools.

## Validation
- `src/lib/routes.test.ts`: `fromHash` for each case in behavior 6; the param parsers accept and reject the cases in behavior 2; `switchTarget` for each rule in behavior 5 (view kept, task dropped, `repo` filter dropped, Add and not-found to Tasks); search parse then stringify returns nuqs's query unchanged.
- `pnpm --dir console build` typechecks every `Link`, `navigate` and `useParams` against the tree.
- `grep -rn "formatPath\|parsePath\|use-route\|history.pushState\|nuqs/adapters/react" console/src` finds nothing.
- By hand in `pnpm fixtures` + `pnpm dev`, listed in the PR: each address in behavior 1; three not-found addresses; `/r/jopgood/FEANOR/runs` rewrites with no extra back entry; a hidden repository; the switcher from Activity with filters and from a task; `/#/Jopgood/feanor/activity?level=error` and `/#tasks`; change filters then Back leaves the page; Cmd-click and Copy link on a sidebar link and a task row; reload on a filtered Activity address.
- The checks in AGENTS.md pass, including the data-table-filters conformance step.

## Delivery
One pull request: the router, the route components split from `App.tsx`, the link changes, the moved API path helpers, the deleted router code, the tests and the doc updates.
