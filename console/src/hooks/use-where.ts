// Where the address is, from the matched route's `staticData` (src/router.tsx): its scope and
// view. On a not-found page the router still lists the routes the address partly matched
// (`/r/o/n/nope` has the repository layout), so the shell asks `NotFoundPage` instead.
import { useMatches } from "@tanstack/react-router";
import type { Scope, View } from "@/lib/routes";

export interface Where {
	scope: Scope | null;
	view: View | null;
	/** The name of a page that isn't one of the views. */
	crumb: string | null;
}

export function useWhere(): Where {
	const scope = useMatches({ select: (ms) => ms.at(-1)?.staticData.scope ?? null });
	const view = useMatches({ select: (ms) => ms.at(-1)?.staticData.view ?? null });
	const crumb = useMatches({ select: (ms) => ms.at(-1)?.staticData.crumb ?? null });
	return { scope, view, crumb };
}
