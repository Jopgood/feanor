// What the root route polls and shares with the routes below it, until JOP-138 moves the
// repository list to TanStack Query: the visible repositories, and the shell's status that a
// route reports up (the Tasks badge, offline) or reads (the Tasks search in the header).
import { createContext, useContext, useEffect } from "react";
import type { ApiFailure } from "@/lib/api";

export interface Repos {
	/** The repositories the session can see, as the API spells them; null until the list loads. */
	repos: string[] | null;
	/** The list's own failure, for the routes' banner. */
	error: ApiFailure | null;
	refresh: () => Promise<void>;
}

export const ReposContext = createContext<Repos>({ repos: null, error: null, refresh: async () => {} });

/** The visible repositories, from the root route. */
export const useRepos = () => useContext(ReposContext);

/**
 * What a route tells the shell: tasks waiting (the Tasks entry's badge), whether its polls are
 * offline, and whether its repository turned out hidden (no repository views in the sidebar).
 */
export interface ShellStatus {
	waiting: number;
	offline: boolean;
	noAccess: boolean;
}

export const NO_STATUS: ShellStatus = { waiting: 0, offline: false, noAccess: false };

export interface Shell {
	report: (status: ShellStatus) => void;
	/** Set while the not-found page shows, so the shell names no repository or view. */
	setLost: (lost: boolean) => void;
	/** The Tasks search, shown in the header on a repository's Tasks. */
	query: string;
	setQuery: (q: string) => void;
}

export const ShellContext = createContext<Shell>({ report: () => {}, setLost: () => {}, query: "", setQuery: () => {} });

export const useShell = () => useContext(ShellContext);

/** Reports a route's status to the shell while it is shown, and clears it when it goes. */
export function useReport({ waiting, offline, noAccess }: ShellStatus) {
	const { report } = useShell();
	useEffect(() => {
		report({ waiting, offline, noAccess });
	}, [report, waiting, offline, noAccess]);
	useEffect(() => () => report(NO_STATUS), [report]);
}

/** Tells the shell the address matched no route while the calling page shows. */
export function useLost() {
	const { setLost } = useShell();
	useEffect(() => {
		setLost(true);
		return () => setLost(false);
	}, [setLost]);
}
