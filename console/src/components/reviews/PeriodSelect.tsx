import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { type Period, PERIOD_LABEL, PERIODS } from "@/lib/review-period";

/** The period the measures cover, by merge date. */
export function PeriodSelect({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
	return (
		// Radix gives back one of the items' values, which are the periods.
		<Select value={value} onValueChange={(v) => onChange(v as Period)}>
			<SelectTrigger size="sm" className="w-36" aria-label="Period, by merge date">
				<SelectValue />
			</SelectTrigger>
			<SelectContent position="popper" align="end">
				<SelectGroup>
					{PERIODS.map((p) => (
						<SelectItem key={p} value={p}>
							{PERIOD_LABEL[p]}
						</SelectItem>
					))}
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}
