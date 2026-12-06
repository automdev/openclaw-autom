import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { PLUGIN_ID } from "./config.js";
import { createAutomWebSearchProvider } from "./provider.js";
export { createAutomWebSearchProvider } from "./provider.js";
export default definePluginEntry({
    id: PLUGIN_ID,
    name: "Autom",
    description: "Web search through the Autom SERP API: Google, Bing, Brave and DuckDuckGo results.",
    register(api) {
        api.registerWebSearchProvider(createAutomWebSearchProvider());
    },
});
