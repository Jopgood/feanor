import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ImagePlus, Plus } from "lucide-react";
import { type ClipboardEvent, type DragEvent, type SyntheticEvent, useRef, useState } from "react";
import Markdown from "react-markdown";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { failure } from "@/data/client";
import { uploadLimitsQuery, useCreateTask, useUpload } from "@/data/new-task";
import { imageMarkdown, insertBlock, placeholder, refusal, settle } from "@/lib/new-task";
import { repoParams } from "@/lib/routes";

const TITLE = "new-task-title";
const DESCRIPTION = "new-task-description";

/**
 * New task (specs/integrations.md, behavior 2): a title and a markdown description, with images picked,
 * pasted or dropped. It creates the tracking issue, starts the task and opens it. What was typed stays
 * when the dialog is closed, until the task is created.
 */
export function NewTask({ repo }: { repo: string }) {
	const navigate = useNavigate();
	const [open, setOpen] = useState(false);
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [problem, setProblem] = useState<string | null>(null);
	/** A task whose first run couldn't be started. */
	const [stuck, setStuck] = useState<number | null>(null);
	const [uploading, setUploading] = useState(0);
	const count = useRef(0);
	const files = useRef<HTMLInputElement>(null);
	const text = useRef<HTMLTextAreaElement>(null);
	const limits = useQuery({ ...uploadLimitsQuery(repo), enabled: open });
	const images = limits.data?.enabled ? limits.data : null;
	const upload = useUpload(repo);
	const create = useCreateTask(repo);
	const error = problem ?? failure(create.error)?.message;

	const show = (issue: number) => {
		setOpen(false);
		setStuck(null);
		void navigate({ to: "/r/$owner/$name/tasks/$issue", params: { ...repoParams(repo), issue } });
	};

	async function add(file: File) {
		if (!images) return;
		const refused = refusal(file, images);
		if (refused) return setProblem(refused);
		const holder = placeholder(file.name, ++count.current);
		const at = text.current?.selectionStart;
		setDescription((d) => insertBlock(d, at ?? d.length, holder));
		setUploading((n) => n + 1);
		try {
			const { url } = await upload.mutateAsync(file);
			setDescription((d) => settle(d, holder, imageMarkdown(file.name, url)));
		} catch (e) {
			setDescription((d) => settle(d, holder, null));
			setProblem(`Couldn't add ${file.name || "the image"}: ${failure(e)?.message}`);
		} finally {
			setUploading((n) => n - 1);
		}
	}

	/** Adds the files of a paste, drop or pick; text goes in as usual. */
	function take(e: SyntheticEvent, list: FileList | null | undefined) {
		if (!list?.length || !images) return;
		e.preventDefault();
		setProblem(null);
		// Each goes in at the cursor, before the last one added, so the first goes in last.
		for (const file of [...list].reverse()) void add(file);
	}

	async function submit(e: SyntheticEvent) {
		e.preventDefault();
		setProblem(null);
		try {
			const made = await create.mutateAsync({ title, description });
			setTitle("");
			setDescription("");
			if (made.started) show(made.issue);
			else setStuck(made.issue);
		} catch {
			// shown from the mutation's own error
		}
	}

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button aria-label="New task">
					<Plus className="size-4" /> <span className="hidden md:inline">New task</span>
				</Button>
			</DialogTrigger>
			<DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>New task</DialogTitle>
					<DialogDescription>
						Creates an issue in <span className="font-mono">{repo}</span> and starts the task. Its questions come to you here, in the console.
					</DialogDescription>
				</DialogHeader>
				{stuck !== null ? (
					<>
						<Alert variant="destructive">
							<AlertTitle>Task #{stuck} was created, but its first run didn't start</AlertTitle>
							<AlertDescription>GitHub didn't accept the run. Open the task: after a minute it offers to try again.</AlertDescription>
						</Alert>
						<DialogFooter>
							<Button onClick={() => show(stuck)}>Open task #{stuck}</Button>
						</DialogFooter>
					</>
				) : (
					<form onSubmit={submit}>
						<FieldGroup className="gap-5">
							<Field>
								<FieldLabel htmlFor={TITLE}>Title</FieldLabel>
								<Input id={TITLE} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={256} required autoComplete="off" disabled={create.isPending} />
							</Field>
							<Field>
								<Tabs defaultValue="write">
									<div className="flex items-center justify-between">
										<FieldLabel htmlFor={DESCRIPTION}>Description</FieldLabel>
										<TabsList>
											<TabsTrigger value="write">Write</TabsTrigger>
											<TabsTrigger value="preview">Preview</TabsTrigger>
										</TabsList>
									</div>
									<TabsContent value="write">
										<Textarea
											ref={text}
											id={DESCRIPTION}
											value={description}
											onChange={(e) => setDescription(e.target.value)}
											onPaste={(e: ClipboardEvent) => take(e, e.clipboardData.files)}
											onDrop={(e: DragEvent) => take(e, e.dataTransfer.files)}
											className="max-h-[45svh] min-h-48 resize-y"
											placeholder="What should change, and how will you know it works?"
											maxLength={40_000}
											disabled={create.isPending}
										/>
									</TabsContent>
									<TabsContent value="preview">
										<div className="md max-h-[45svh] min-h-48 overflow-y-auto rounded-md border px-3 py-2 text-sm leading-relaxed break-words">
											{description.trim() ? <Markdown>{description}</Markdown> : <p className="text-muted-foreground">Nothing to preview.</p>}
										</div>
									</TabsContent>
								</Tabs>
								<FieldDescription>
									{limits.data && !images
										? "Markdown. This relay has no storage for images."
										: "Markdown. Paste, drop or add images: only people who can write to this repository, and its runs, can open them."}
								</FieldDescription>
							</Field>
							{error && <FieldError>{error}</FieldError>}
							<DialogFooter className="sm:justify-between">
								{images ? (
									<>
										<input ref={files} type="file" hidden multiple accept={images.types.join(",")} aria-label="Images" onChange={(e) => {
											take(e, e.target.files);
											e.target.value = ""; // the same file can be picked again
										}} />
										<Button type="button" variant="outline" disabled={create.isPending} onClick={() => files.current?.click()}>
											{uploading ? <Spinner /> : <ImagePlus />} {uploading ? "Adding…" : "Add images"}
										</Button>
									</>
								) : (
									<span />
								)}
								<div className="flex justify-end gap-2">
									<DialogClose asChild>
										<Button type="button" variant="outline">
											Cancel
										</Button>
									</DialogClose>
									<Button type="submit" disabled={!title.trim() || uploading > 0 || create.isPending}>
										{create.isPending && <Spinner />} Start task
									</Button>
								</div>
							</DialogFooter>
						</FieldGroup>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}
