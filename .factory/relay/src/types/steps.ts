// What `POST /runner/steps` answers (src/step-tasks.ts). The runner parses it with `StepsResponse`
// (runner/schemas/relay.ts).

export interface StepsCreated {
	steps: {
		/** 1 is the first. */
		step: number;
		title: string;
		/** Its name for people: its mirror's in the origin, such as JOP-131, else its tracking issue's. */
		identifier: string;
		url: string;
		/** Its tracking issue. */
		issue: number;
	}[];
	/** The task's page in the console, where its steps start. */
	console: string;
	/** Why the origin doesn't show every step. */
	mirror_error?: string;
}
