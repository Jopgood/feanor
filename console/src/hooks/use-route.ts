// The console's router over the History API (specs/console-state.md, Routing). `useRoute` reads
// the path and follows back, forward and `go`; `listenForLinks` handles plain left clicks on the
// console's own links in the page, so their `href`s stay real for new tabs and Copy link.
import { useEffect, useState } from "react";
import { ALL, formatPath, handlesClick, parsePath, type Route } from "@/lib/route";

/** `pushState` doesn't fire `popstate`, so `go` tells `useRoute` itself. */
const NAVIGATE = "feanor:navigate";

const current = () => parsePath(location.pathname, location.search);

/** The route in the address, following back, forward and links. The bare `/` becomes `/all`. */
export function useRoute(): Route {
	const [route, setRoute] = useState<Route>(() => current() ?? ALL);
	useEffect(() => {
		const sync = () => {
			const r = current();
			if (!r) history.replaceState(null, "", formatPath(ALL));
			setRoute(r ?? ALL);
		};
		sync();
		window.addEventListener("popstate", sync);
		window.addEventListener(NAVIGATE, sync);
		return () => {
			window.removeEventListener("popstate", sync);
			window.removeEventListener(NAVIGATE, sync);
		};
	}, []);
	return route;
}

/** Go to an address in the console: one history entry, no reload. */
export function go(path: string) {
	if (path === location.pathname + location.search) return;
	history.pushState(null, "", path);
	window.dispatchEvent(new Event(NAVIGATE));
}

/** Handles plain left clicks on the console's links with `go`. Call once, at startup. */
export function listenForLinks() {
	document.addEventListener("click", (event) => {
		if (!(event.target instanceof Element)) return;
		const link = event.target.closest("a[href]");
		if (!(link instanceof HTMLAnchorElement)) return;
		const url = new URL(link.href);
		const click = {
			button: event.button,
			metaKey: event.metaKey,
			ctrlKey: event.ctrlKey,
			shiftKey: event.shiftKey,
			altKey: event.altKey,
			defaultPrevented: event.defaultPrevented,
			target: link.getAttribute("target") ?? "",
			download: link.hasAttribute("download"),
			url,
			origin: location.origin,
		};
		if (!handlesClick(click)) return;
		event.preventDefault();
		go(url.pathname + url.search);
	});
}
