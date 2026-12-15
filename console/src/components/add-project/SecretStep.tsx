import { Check, CircleAlert } from "lucide-react";
import { useId, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { failed, type PermissionGaps, type SecretState, type Step, secretKey, usePutSecret } from "@/data/projects";
import { SECRET_NAMES, sealedSecret, type SecretName } from "@/lib/seal";
import { CommandLine } from "./CommandLine";
import { errorText } from "./status";
import { StepError } from "./StepError";

/**
 * Step 4 (behavior 7): seal the Claude token in the browser and save it. Without the Secrets
 * permission, show the `gh secret set` command and a Mark done kept in this browser.
 */
export function SecretStep({
	repo,
	secret,
	perms,
	marked,
	onMark,
	onRetry,
}: {
	repo: string;
	secret: Step<SecretState>;
	perms: Step<PermissionGaps>;
	marked: boolean;
	onMark: (on: boolean) => void;
	/** Reads the step again. */
	onRetry: () => Promise<unknown>;
}) {
	const [name, setName] = useState<SecretName>("CLAUDE_CODE_OAUTH_TOKEN");
	if (failed(secret)) return <StepError error={secret.error} onRetry={onRetry} />;

	const command = `gh secret set ${name} --repo ${repo}`;

	if (secret.done)
		return (
			<p className="text-sm text-muted-foreground">
				<span className="font-mono text-foreground">{secret.present.join(" and ")}</span> {secret.present.length === 1 ? "is" : "are"} set on {repo}.
			</p>
		);

	if (!secret.writable)
		return (
			<CommandFallback repo={repo} command={command} settingsUrl={failed(perms) ? null : perms.settingsUrl} marked={marked} onMark={onMark} />
		);

	return (
		<>
			<SecretForm repo={repo} name={name} onName={setName} />
			<details className="text-sm">
				<summary className="cursor-pointer text-muted-foreground">Prefer the command line?</summary>
				<div className="mt-2">
					<CommandLine command={command} />
				</div>
			</details>
		</>
	);
}

function SecretForm({ repo, name, onName }: { repo: string; name: SecretName; onName: (n: SecretName) => void }) {
	const [value, setValue] = useState("");
	// Saving invalidates the repository's state, so the step reads done (specs/data-access-layer.md, behavior 12).
	const putSecret = usePutSecret(repo);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const id = useId();

	async function save() {
		setBusy(true);
		setError(null);
		try {
			const sealed = await sealedSecret(name, value, await secretKey(repo));
			setValue(""); // cleared once the sealed value is on its way
			await putSecret.mutateAsync(sealed);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="space-y-2">
			<p className="text-sm text-muted-foreground">
				Paste a Claude token. Your browser seals it with the repository's public key, so the Feanor Worker only sees ciphertext.
			</p>
			<div className="flex flex-wrap items-end gap-2">
				<div className="grid gap-1 text-xs text-muted-foreground">
					<label htmlFor={`${id}-name`}>Name</label>
					<Select value={name} onValueChange={(v) => onName(v as SecretName /* the items are SECRET_NAMES */)}>
						<SelectTrigger id={`${id}-name`} size="sm" className="min-w-48">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{SECRET_NAMES.map((n) => (
								<SelectItem key={n} value={n}>
									{n}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<label className="grid min-w-64 flex-1 gap-1 text-xs text-muted-foreground">
					Value
					<Input type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} placeholder="sk-ant-…" />
				</label>
				<Button size="sm" disabled={!value.trim() || busy} onClick={save}>
					{busy && <Spinner />} Seal and save
				</Button>
			</div>
			{error && <p className="text-sm text-status-red-foreground">{error}</p>}
		</div>
	);
}

function CommandFallback({
	repo,
	command,
	settingsUrl,
	marked,
	onMark,
}: {
	repo: string;
	command: string;
	settingsUrl: string | null;
	marked: boolean;
	onMark: (on: boolean) => void;
}) {
	return (
		<div className="space-y-2">
			<Alert>
				<CircleAlert />
				<AlertTitle>The App can't set secrets on {repo}</AlertTitle>
				<AlertDescription>
					<span>
						It doesn't have the Secrets permission
						{settingsUrl && (
							<>
								{" "}
								(
								<a className="text-link hover:underline" href={settingsUrl} target="_blank" rel="noreferrer">
									accept it on GitHub
								</a>
								)
							</>
						)}
						. Set the secret from the command line, then mark this step done.
					</span>
				</AlertDescription>
			</Alert>
			<CommandLine command={command} />
			{marked ? (
				<div className="flex items-center gap-3 text-sm text-muted-foreground">
					<Check className="size-4 text-status-green-foreground" /> Marked done in this browser.
					<Button variant="ghost" size="sm" onClick={() => onMark(false)}>
						Undo
					</Button>
				</div>
			) : (
				<Button size="sm" variant="outline" onClick={() => onMark(true)}>
					<Check className="size-3.5" /> Mark done
				</Button>
			)}
		</div>
	);
}
