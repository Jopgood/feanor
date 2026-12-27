// The Reviews page (specs/review-measures.md, behaviors 15 and 16): how Feanor's reviews of merged pull
// requests turned out, for each preset. The period is in the address.
import { useQuery } from "@tanstack/react-query";
import { useQueryStates } from "nuqs";
import { SectionHeader } from "@feanor/section-header";
import { StepError } from "@/components/add-project/StepError";
import { Loading } from "@/components/app/Loading";
import { MeasuresTable } from "@/components/reviews/MeasuresTable";
import { NoMeasures } from "@/components/reviews/NoMeasures";
import { PeriodSelect } from "@/components/reviews/PeriodSelect";
import { failure } from "@/data/client";
import { measuresQuery } from "@/data/reviews";
import { periodDays, reviewSearch } from "@/lib/review-period";
import { BUG_ROWS, OTHER_GROUPS } from "@/lib/reviews";

export function Reviews({ repo }: { repo: string }) {
	const [{ days: period }, setSearch] = useQueryStates(reviewSearch, { history: "replace" });
	const { data, error, refetch } = useQuery(measuresQuery(repo, periodDays(period)));
	const failed = failure(error);
	return (
		<div className="max-w-5xl space-y-6 p-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="text-sm text-muted-foreground">How Feanor's reviews of merged pull requests turned out.</p>
				<PeriodSelect value={period} onChange={(days) => void setSearch({ days })} />
			</div>
			{failed && <StepError error={failed.message} onRetry={refetch} />}
			{!failed && !data && <Loading />}
			{data && data.presets.length === 0 && <NoMeasures reviewed={data.reviewed} onAll={period === "all" ? null : () => void setSearch({ days: "all" })} />}
			{data && data.presets.length > 0 && (
				<>
					<section className="space-y-3">
						<SectionHeader n={1} title="Bugs and rounds" />
						<MeasuresTable label="Bugs and rounds" presets={data.presets} groups={[{ rows: BUG_ROWS }]} />
					</section>
					<section className="space-y-3">
						<SectionHeader n={2} title="Nits and pre-existing problems">
							Not counted in the rates above
						</SectionHeader>
						<MeasuresTable label="Nits and pre-existing problems" presets={data.presets} groups={OTHER_GROUPS} />
					</section>
				</>
			)}
		</div>
	);
}
