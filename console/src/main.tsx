import { enableHistorySync, NuqsAdapter } from "nuqs/adapters/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { listenForLinks } from "./hooks/use-route";
import { fromHash } from "./lib/route";
import "./index.css";

// Old `#/…` links (from Linear, bookmarks) open their page at its path, filters included, before
// the first render. The console was served at `/`, so only that path had them.
const moved = location.pathname === "/" ? fromHash(location.hash) : null;
if (moved) history.replaceState(null, "", moved);

listenForLinks();
// `go` moves with `pushState`; nuqs follows it so the Activity view reads the new query.
enableHistorySync();

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<NuqsAdapter>
			<App />
		</NuqsAdapter>
	</StrictMode>,
);
