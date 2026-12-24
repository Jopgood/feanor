import { Bot, MessageSquare, Play, Wrench } from "lucide-react";
import type { Span } from "@/data/traces";

/** Each span type's name, icon and bar. The icon and name carry the type; the bar's colour only helps. */
export const SPAN_TYPE: Record<Span["type"], { label: string; icon: typeof Bot; bar: string }> = {
	stage: { label: "Stage", icon: Play, bar: "bg-foreground/80" },
	turn: { label: "Turn", icon: MessageSquare, bar: "bg-foreground/35" },
	tool: { label: "Tool call", icon: Wrench, bar: "bg-link" },
	subagent: { label: "Subagent", icon: Bot, bar: "bg-foreground/80" },
};
