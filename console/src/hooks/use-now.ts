import * as React from "react";

/** The time now, updated every `ms` (a minute by default), for labels and presets relative to now. */
export function useNow(ms = 60_000): number {
	const [now, setNow] = React.useState(Date.now);
	React.useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), ms);
		return () => clearInterval(id);
	}, [ms]);
	return now;
}
