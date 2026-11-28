import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailure, get } from "./api";

export const POLL_MS = 10_000;

/** Fetches a path now and every 10 s, pausing while the tab is hidden. Keeps the last data on failure. */
export function usePoll<T>(path: string) {
	const [data, setData] = useState<T | null>(null);
	const [error, setError] = useState<ApiFailure | null>(null);
	const alive = useRef(true);

	const refresh = useCallback(async () => {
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
