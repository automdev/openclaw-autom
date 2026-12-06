import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  API_KEY_ENV,
  CREDENTIAL_PATH,
  ENGINES,
  PROVIDER_ID,
  enablePluginInConfig,
  getConfiguredCredential,
  getScopedCredential,
  resolveSettings,
  setConfiguredCredential,
  setScopedCredential,
} from "./config.js";
import { MAX_COUNT, executeAutomSearch } from "./search.js";

export type WebSearchProviderPlugin = Parameters<OpenClawPluginApi["registerWebSearchProvider"]>[0];
type WebSearchProviderToolDefinition = NonNullable<ReturnType<WebSearchProviderPlugin["createTool"]>>;

export const AUTOM_SEARCH_PARAMETERS = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Search query. Search operators such as site:, intitle: and quotes work with the Google engine.",
    },
    count: {
      type: "integer",
      description: `Number of results to return (1-${MAX_COUNT}).`,
      minimum: 1,
      maximum: MAX_COUNT,
    },
    engine: {
      type: "string",
      enum: [...ENGINES],
      description: "Search engine to query. Defaults to the configured engine (google unless changed).",
    },
    country: {
      type: "string",
      description: "2-letter country code for region-specific results, for example 'us', 'de', 'fr'.",
    },
    language: {
      type: "string",
      description:
        "Language code for results, for example 'en', 'de', 'pt-br'. With the bing engine it needs a country or a region (en-gb).",
    },
    freshness: {
      type: "string",
      enum: ["day", "week", "month", "year"],
      description: "Only results from the past day, week, month or year. google engine only.",
    },
    date_after: {
      type: "string",
      description: "Only results published on or after this date (YYYY-MM-DD). google engine only.",
    },
    date_before: {
      type: "string",
      description: "Only results published on or before this date (YYYY-MM-DD). google engine only.",
    },
  },
  required: ["query"],
  additionalProperties: false,
} as const;

export function createAutomWebSearchProvider(): WebSearchProviderPlugin {
  return {
    id: PROVIDER_ID,
    label: "Autom",
    hint: "Google, Bing, Brave and DuckDuckGo results · country/language/time filters",
    onboardingScopes: ["text-inference"],
    credentialLabel: "Autom API key",
    envVars: [API_KEY_ENV],
    placeholder: "your Autom API key",
    signupUrl: "https://app.autom.dev",
    docsUrl: "https://github.com/automdev/openclaw-autom#readme",
    autoDetectOrder: 70,
    credentialPath: CREDENTIAL_PATH,
    inactiveSecretPaths: [CREDENTIAL_PATH],
    getCredentialValue: (searchConfig) => getScopedCredential(searchConfig),
    setCredentialValue: (searchConfigTarget, value) => setScopedCredential(searchConfigTarget, value),
    getConfiguredCredentialValue: (config) => getConfiguredCredential(config),
    setConfiguredCredentialValue: (configTarget, value) => setConfiguredCredential(configTarget, value),
    applySelectionConfig: (config) => enablePluginInConfig(config),
    createTool: (ctx): WebSearchProviderToolDefinition => {
      return {
        description:
          "Search the web with Autom: live Google results by default, or Bing, Brave and DuckDuckGo. Supports country and language, and time filters (freshness, date range) on Google. Returns titles, URLs, snippets and dates.",
        parameters: AUTOM_SEARCH_PARAMETERS as unknown as WebSearchProviderToolDefinition["parameters"],
        execute: async (args, context) => {
          // Read settings on every call so config and env changes apply without a reload.
          const settings = resolveSettings(ctx.config, ctx.searchConfig);
          return await executeAutomSearch(args, settings, { signal: context?.signal });
        },
      };
    },
  };
}
