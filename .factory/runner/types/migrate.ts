// `.factory/migrate.ts`: how a repository's `.factory/` files compare to Feanor's.
// Paths are relative to `.factory/`.
export interface Plan {
	/** Identical to a default. */
	delete: string[];
	/** Same path as a default, different bytes: kept, warned. */
	changed: string[];
	/** No default: kept. */
	extra: string[];
}
