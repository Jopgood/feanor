// "Mark done" for the Claude secret when the App can't set it (Add a project, behavior 7). It is the
// only part of the flow that is stored, and only in this browser.

const key = (repo: string) => `feanor:secret-done:${repo.toLowerCase()}`;

export function readSecretMark(repo: string): boolean {
	try {
		return localStorage.getItem(key(repo)) === "1";
	} catch {
		return false;
	}
}

export function writeSecretMark(repo: string, on: boolean): void {
	try {
		if (on) localStorage.setItem(key(repo), "1");
		else localStorage.removeItem(key(repo));
	} catch {}
}
