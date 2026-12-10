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
	server: {
		port: 5173,
		proxy: {
			// The proxy sends the API's Host, so the relay's origin check on writes (Add a project)
			// sees the page's origin as another site: send the API's own origin instead.
			"/api": {
				target: api,
				changeOrigin: true,
				configure: (proxy) => {
					proxy.on("proxyReq", (req) => {
						if (req.getHeader("origin")) req.setHeader("origin", new URL(api).origin);
					});
				},
			},
			"/console/auth": api,
		},
	},
});
