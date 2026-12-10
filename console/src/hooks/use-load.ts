import { useCallback, useEffect, useState } from "react";
import { ApiFailure, get } from "@/lib/api";

/** A one-off load with a reload, for pages that never poll (Add a project, behavior 6). A null path loads nothing. */
export function useLoad<T>(path: string | null) {
	const [data, setData] = useState<T | null>(null);
	const [error, setError] = useState<ApiFailure | null>(null);
	const [loading, setLoading] = useState(false);
	const reload = useCallback(async () => {
		if (!path) return;
		setLoading(true);
		try {
			setData(await get<T>(path));
			setError(null);
		} catch (e) {
			setError(e instanceof ApiFailure ? e : new ApiFailure("api", String(e)));
		} finally {
			setLoading(false);
		}
	}, [path]);
	useEffect(() => {
		setData(null);
		setError(null);
		void reload();
	}, [reload]);
	return { data, error, loading, reload };
}
