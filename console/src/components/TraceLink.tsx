import { Link } from "@tanstack/react-router";
import type { TraceRef } from "@/data/reviews";
import { repoParams } from "@/lib/routes";
import { noTraceLabel } from "@/lib/steps";

/** A link to a trace's page. `of` names what it is the trace of. */
export function TraceLink({ repo, id, of }: { repo: string; id: string; of: string }) {
	return (
		<Link className="text-link hover:underline" to="/r/$owner/$name/traces/$trace" params={{ ...repoParams(repo), trace: id }} search={{}} aria-label={`Open the ${of} trace`}>
			Open trace
		</Link>
	);
}

/** The link while the trace is stored, else why there is none. */
export function TraceOrWhy({ repo, trace, of }: { repo: string; trace: TraceRef; of: string }) {
	const missing = noTraceLabel(trace.status);
	return missing === null && trace.id ? <TraceLink repo={repo} id={trace.id} of={of} /> : <span className="text-muted-foreground">{missing}</span>;
}
