import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailure, get } from "./api";

export const POLL_MS = 10_000;

/** What `usePoll` returns: the last data and failure, and a way to fetch again now. */
export interface Poll<T> {
	data: T | null;
	error: ApiFailure | null;
	refresh: () => Promise<void>;
}

/**
 * Fetches a path now and every 10 s, pausing while the tab is hidden. Keeps the last data on failure.
 * A null path fetches nothing. A new path starts empty, so one repository's data never shows under another's.
 */
export function usePoll<T>(path: string | null): Poll<T> {
	const [data, setData] = useState<T | null>(null);
	const [error, setError] = useState<ApiFailure | null>(null);
	const alive = useRef(true);
	const [shown, setShown] = useState(path);
	if (shown !== path) {
		setShown(path);
		setData(null);
		setError(null);
	}

	const refresh = useCallback(async () => {
		if (!path) return;
		try {
			const d = await get<T>(path);
			if (alive.current) {
				setData(d);
				setError(null);
			}
		} catch (e) {
			if (alive.current) setError(e as ApiFailure);
		}
	}, [path]);

	useEffect(() => {
		alive.current = true;
		refresh();
		const id = setInterval(() => {
			if (!document.hidden) refresh();
		}, POLL_MS);
		const onVisible = () => !document.hidden && refresh();
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			alive.current = false;
			clearInterval(id);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [refresh]);

	return { data, error, refresh };
}
