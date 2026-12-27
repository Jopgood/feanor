export function CommitLink({ repo, sha }: { repo: string; sha: string }) {
	return (
		<a className="font-mono text-xs text-link hover:underline" href={`https://github.com/${repo}/commit/${sha}`} target="_blank" rel="noreferrer">
			{sha.slice(0, 7)}
		</a>
	);
}
