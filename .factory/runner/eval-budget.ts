// The incident eval's money (specs/review-measures.md, behavior 28). Cases run at the same time, so each
// one reserves the most it can cost before it starts: together they can't pass the eval's limit.

/** The least a review is started with: less would only be lost. */
export const MIN_REVIEW_USD = 1;

export interface Purse {
	/** What a case may spend, up to `want`, or null when too little is left. It waits while a running case may still give some back. */
	take: (want: number, least: number) => Promise<number | null>;
	/** Ends a case's reservation, with what it really cost. */
	settle: (taken: number, spent: number) => void;
}

export function createPurse(total: number): Purse {
	let free = total;
	let running = 0;
	let waiting: (() => void)[] = [];
	return {
		take: async (want, least) => {
			while (free < want && running > 0) await new Promise<void>((resolve) => waiting.push(resolve));
			const taken = Math.min(want, free);
			if (taken < least) return null;
			free -= taken;
			running++;
			return taken;
		},
		settle: (taken, spent) => {
			free += taken - spent;
			running--;
			const all = waiting;
			waiting = [];
			for (const wake of all) wake();
		},
	};
}
