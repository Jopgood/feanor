// The Reviews page's period (specs/review-measures.md, behavior 15), in the address, so a copied link
// opens the same one. nuqs reads and writes it.
import { parseAsStringLiteral } from "nuqs/server";

export const PERIODS = ["30", "90", "all"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABEL: Record<Period, string> = { "30": "Last 30 days", "90": "Last 90 days", all: "All time" };

export const reviewSearch = { days: parseAsStringLiteral(PERIODS).withDefault("30") };

/** The period in days, or null for all time. */
export const periodDays = (p: Period): number | null => (p === "all" ? null : Number(p));
