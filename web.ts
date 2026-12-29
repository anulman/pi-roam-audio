import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { pageHold } from "@earendil-works/pi-roam/v1/web";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { audio } from "./plugin.ts";
import { registerRoutes } from "./routes.ts";
import { controls } from "./settings.tsx";

const messages = audio.messages({ en: { section: "Audio" } });
export default defineFacet((host, self) => {
	const routes = registerRoutes(host);
	const ui = controls(routes.providers, routes.clients, routes.select);
	pageHold(self, ui.Hold);
	preferenceSection(self, {
		name: "audio",
		title: messages.message("section"),
		icon: ui.Icon,
		component: ui.Settings,
	});
	self.contribute(Translations, messages.translations);
});
