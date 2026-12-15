// "Mark done" for the Claude secret when the App can't set it (Add a project, behavior 7). It is the
// only part of the flow that is stored, and only in this browser, in the preferences store.
import { preferences, secretMarked } from "@/lib/preferences";

export function readSecretMark(repo: string): boolean {
	return secretMarked(preferences.getState(), repo);
}

export function writeSecretMark(repo: string, on: boolean): void {
	preferences.getState().setSecretMark(repo, on);
}
