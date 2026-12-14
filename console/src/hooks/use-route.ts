import { useEffect, useState } from "react";
import { ALL, formatHash, parseHash, type Route } from "@/lib/route";

/** The route in the address, following back, forward and links. The bare address becomes `#/all`. */
export function useRoute(): Route {
	const [route, setRoute] = useState<Route>(() => parseHash(location.hash) ?? ALL);
	useEffect(() => {
		const sync = () => {
			const r = parseHash(location.hash);
			if (!r) history.replaceState(null, "", formatHash(ALL));
			setRoute(r ?? ALL);
		};
		sync();
		window.addEventListener("hashchange", sync);
		return () => window.removeEventListener("hashchange", sync);
	}, []);
	return route;
}

/** Go to an address in the console. */
export const go = (hash: string) => {
	location.hash = hash;
};
