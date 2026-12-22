import * as React from "react";
import { LIVE_TAIL_MS } from "@/lib/activity-timeline";

/** Whether a task's timeline follows new rows: while the task runs, and for LIVE_TAIL_MS after it stops. */
export function useTaskLive(running: boolean): boolean {
	const [tail, setTail] = React.useState(false);
	// State adjusted during render, as in use-live-marker.ts, so polling doesn't stop for a frame between the two.
	const [wasRunning, setWasRunning] = React.useState(running);
	if (wasRunning !== running) {
		setWasRunning(running);
		setTail(!running);
	}
	React.useEffect(() => {
		if (!tail) return;
		const id = setTimeout(() => setTail(false), LIVE_TAIL_MS);
		return () => clearTimeout(id);
	}, [tail]);
	return running || tail;
}
