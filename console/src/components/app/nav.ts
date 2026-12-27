import { Activity, Clock, ListTodo, Plug, ScanSearch, Workflow, Zap } from "lucide-react";
import type { View } from "@/lib/routes";

/** A repository's views, in the sidebar's order. */
export const NAV: { id: View; label: string; icon: typeof ListTodo }[] = [
	{ id: "tasks", label: "Tasks", icon: ListTodo },
	{ id: "activity", label: "Activity", icon: Activity },
	{ id: "blueprint", label: "Blueprint", icon: Workflow },
	{ id: "automations", label: "Automations", icon: Zap },
	{ id: "runs", label: "Runs", icon: Clock },
	{ id: "reviews", label: "Reviews", icon: ScanSearch },
	{ id: "integrations", label: "Integrations", icon: Plug },
];
