// What the Linear integration's modules (src/integrations/linear/) hand each other.

/** A Linear workspace's agent config: its app token and who the app is. */
export interface AgentConfig {
	appUserId: string | undefined;
	appToken: string;
}
