/** Connections from accounts that aren't the user's: only how many, never whose. */
export function Others({ count, name }: { count: number; name: string }) {
	if (!count) return null;
	return (
		<p className="text-sm text-muted-foreground">
			{count === 1
				? `1 connection is from a ${name} account you aren't connected to. Only someone connected to it can change it.`
				: `${count} connections are from ${name} accounts you aren't connected to. Only someone connected to them can change them.`}
		</p>
	);
}
