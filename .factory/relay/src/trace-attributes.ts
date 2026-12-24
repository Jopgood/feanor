// The names an exported trace uses (trace-export.ts), all in this file because OpenTelemetry's GenAI
// conventions are still in development: https://github.com/open-telemetry/semantic-conventions-genai
// (docs/gen-ai/ and docs/anthropic/, read December 2026). A rename there is a change here only.

/** `gen_ai.operation.name` for each kind of span. */
export const OPERATION = { agent: "invoke_agent", turn: "chat", tool: "execute_tool" } as const;

/** `gen_ai.provider.name`, which the conventions fix for Anthropic's models. */
export const PROVIDER = "anthropic";

/** `error.type` when the kind of error isn't known. Feanor stores only that a span failed. */
export const ERROR_OTHER = "_OTHER";

/** The conventions' own attributes. */
export const GEN_AI = {
	operation: "gen_ai.operation.name",
	provider: "gen_ai.provider.name",
	agentName: "gen_ai.agent.name",
	agentRoot: "gen_ai.agent.invocation.root",
	requestModel: "gen_ai.request.model",
	responseModel: "gen_ai.response.model",
	responseId: "gen_ai.response.id",
	toolName: "gen_ai.tool.name",
	toolCallId: "gen_ai.tool.call.id",
	/** Every input token, cached ones included. On an agent, its own turns' without its subagents'. */
	inputTokens: "gen_ai.usage.input_tokens",
	cacheReadTokens: "gen_ai.usage.cache_read.input_tokens",
	cacheWriteTokens: "gen_ai.usage.cache_write.input_tokens",
	outputTokens: "gen_ai.usage.output_tokens",
	errorType: "error.type",
	// Content, sent only with TRACE_EXPORT_PREVIEWS.
	inputMessages: "gen_ai.input.messages",
	outputMessages: "gen_ai.output.messages",
	toolArguments: "gen_ai.tool.call.arguments",
	toolResult: "gen_ai.tool.call.result",
} as const;

/** What the conventions have no name for. */
export const FEANOR = {
	/** The span's name in the console, such as `Turn 3` or a subagent's description. */
	name: "feanor.name",
	cost: "feanor.cost_usd",
	// The stage's own.
	repo: "feanor.repo",
	issue: "feanor.issue",
	runId: "feanor.run_id",
	status: "feanor.status",
	otherCost: "feanor.other_cost_usd",
	spansDropped: "feanor.spans_dropped",
	// A stage's or subagent's totals, with the subagents inside it. Input includes cached tokens, as above.
	totalInputTokens: "feanor.total.input_tokens",
	totalCacheReadTokens: "feanor.total.cache_read.input_tokens",
	totalCacheWriteTokens: "feanor.total.cache_write.input_tokens",
	totalOutputTokens: "feanor.total.output_tokens",
} as const;

export const SERVICE_NAME = "service.name";
