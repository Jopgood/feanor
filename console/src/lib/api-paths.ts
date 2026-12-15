// The relay's API paths for one repository, with owner and name encoded.

/** The Add a project API path for a repository: `/api/projects/owner/name/...rest`. */
export function projectApi(repo: string, ...rest: string[]): string {
	const [owner, name] = repo.split("/");
	return ["/api/projects", encodeURIComponent(owner), encodeURIComponent(name), ...rest].join("/");
}

/** The API path for a repository: `/api/repos/owner/name/...rest`. */
export function repoApi(repo: string, ...rest: (string | number)[]): string {
	const [owner, name] = repo.split("/");
	return ["/api/repos", encodeURIComponent(owner), encodeURIComponent(name), ...rest.map(String)].join("/");
}
