import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// The API is the relay Worker (`wrangler dev` in .factory/relay, port 8787), or
// `pnpm fixtures` for seeded demo data. Override with CONSOLE_API.
const api = process.env.CONSOLE_API ?? "http://localhost:8787";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	resolve: {
		alias: {
			"@feanor": fileURLToPath(new URL("./registry/feanor", import.meta.url)),
			"@": fileURLToPath(new URL("./src", import.meta.url)),
		},
	},
	server: { port: 5173, proxy: { "/api": api, "/console/auth": api } },
});
