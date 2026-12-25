import { useLocation } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import type { Integration } from "@/data/integrations";
import { comeBack } from "@/lib/connections";

/** An integration none of the user's accounts is connected to yet: show which is theirs, or add Feanor to it first. Both come back here. */
export function ConnectAccount({ integration: i }: { integration: Integration }) {
	const { pathname } = useLocation();
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap gap-2">
				{i.identify && (
					<Button asChild size="sm">
						<a href={comeBack(i.identify, pathname)}>Connect {i.displayName}</a>
					</Button>
				)}
				{i.install && (
					<Button asChild size="sm" variant="outline">
						<a href={comeBack(i.install, pathname)}>Add Feanor to {i.displayName}</a>
					</Button>
				)}
			</div>
			{i.identify && i.install && <p className="text-xs text-muted-foreground">New to Feanor in your {i.displayName} workspace? An admin there adds it once, then everyone can connect.</p>}
		</div>
	);
}
