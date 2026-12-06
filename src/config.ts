import type { OpenClawConfig } from "openclaw/plugin-sdk/plugin-entry";

export const PLUGIN_ID = "autom";
export const PROVIDER_ID = "autom";
export const API_KEY_ENV = "AUTOM_API_KEY";
export const CREDENTIAL_PATH = `plugins.entries.${PLUGIN_ID}.config.webSearch.apiKey`;

export const ENGINES = ["google", "bing", "brave", "duckduckgo"] as const;
export type Engine = (typeof ENGINES)[number];

type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ensureRecord(target: UnknownRecord, key: string): UnknownRecord {
  const current = target[key];
  if (isRecord(current)) {
    return current;
  }
  const next: UnknownRecord = {};
  target[key] = next;
  return next;
}

/** `plugins.entries.autom.config.webSearch`, when present. */
export function readPluginWebSearchConfig(config: unknown): UnknownRecord | undefined {
  if (!isRecord(config)) {
    return undefined;
  }
  const plugins = isRecord(config.plugins) ? config.plugins : undefined;
  const entries = isRecord(plugins?.entries) ? plugins.entries : undefined;
  const entry = isRecord(entries?.[PLUGIN_ID]) ? entries[PLUGIN_ID] : undefined;
  const pluginConfig = isRecord(entry?.config) ? entry.config : undefined;
  return isRecord(pluginConfig?.webSearch) ? pluginConfig.webSearch : undefined;
}

/** Credential stored under `tools.web.search.autom.apiKey`. */
export function getScopedCredential(searchConfig?: UnknownRecord): unknown {
  const scoped = searchConfig?.[PROVIDER_ID];
  return isRecord(scoped) ? scoped.apiKey : undefined;
}

export function setScopedCredential(searchConfigTarget: UnknownRecord, value: unknown): void {
  ensureRecord(searchConfigTarget, PROVIDER_ID).apiKey = value;
}

export function getConfiguredCredential(config?: OpenClawConfig): unknown {
  return readPluginWebSearchConfig(config)?.apiKey;
}

export function setConfiguredCredential(configTarget: OpenClawConfig, value: unknown): void {
  const target = configTarget as UnknownRecord;
  const entries = ensureRecord(ensureRecord(target, "plugins"), "entries");
  const entry = ensureRecord(entries, PLUGIN_ID);
  if (entry.enabled === undefined) {
    entry.enabled = true;
  }
  ensureRecord(ensureRecord(entry, "config"), "webSearch").apiKey = value;
}

/** Enable the plugin (and allowlist it when an allowlist exists) once Autom is picked. */
export function enablePluginInConfig(config: OpenClawConfig): OpenClawConfig {
  const plugins = isRecord(config.plugins) ? (config.plugins as UnknownRecord) : {};
  if (plugins.enabled === false) {
    return config;
  }
  if (Array.isArray(plugins.deny) && plugins.deny.includes(PLUGIN_ID)) {
    return config;
  }
  const entries = isRecord(plugins.entries) ? plugins.entries : {};
  const entry = isRecord(entries[PLUGIN_ID]) ? entries[PLUGIN_ID] : {};
  const nextPlugins: UnknownRecord = {
    ...plugins,
    entries: { ...entries, [PLUGIN_ID]: { ...entry, enabled: true } },
  };
  if (Array.isArray(plugins.allow) && !plugins.allow.includes(PLUGIN_ID)) {
    nextPlugins.allow = [...plugins.allow, PLUGIN_ID];
  }
  return { ...config, plugins: nextPlugins } as OpenClawConfig;
}

export type ResolvedSettings = {
  /** Undefined when no key is configured; `null` when a SecretRef was not resolved. */
  apiKey: string | null | undefined;
  engine: Engine;
  country?: string;
  language?: string;
  maxResults?: number;
  timeoutSeconds: number;
  cacheTtlMs: number;
};

function readSecretString(value: unknown): string | null | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  // A SecretRef object that the host did not resolve.
  return isRecord(value) ? null : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function isEngine(value: unknown): value is Engine {
  return typeof value === "string" && (ENGINES as readonly string[]).includes(value);
}

/**
 * Merge plugin settings with the shared `tools.web.search` settings.
 * Key order: plugin config, then `tools.web.search.autom.apiKey`, then AUTOM_API_KEY.
 */
export function resolveSettings(
  config: unknown,
  searchConfig: UnknownRecord | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedSettings {
  const pluginConfig = readPluginWebSearchConfig(config) ?? {};
  const scoped = isRecord(searchConfig?.[PROVIDER_ID]) ? searchConfig[PROVIDER_ID] : {};

  let apiKey = readSecretString(pluginConfig.apiKey);
  if (apiKey === undefined) {
    apiKey = readSecretString(scoped.apiKey);
  }
  if (apiKey === undefined) {
    apiKey = readSecretString(env[API_KEY_ENV]);
  }

  const engineSetting = readOptionalString(pluginConfig.engine)?.toLowerCase();
  const cacheTtlMinutes = searchConfig?.cacheTtlMinutes;

  return {
    apiKey,
    engine: isEngine(engineSetting) ? engineSetting : "google",
    country: readOptionalString(pluginConfig.country),
    language: readOptionalString(pluginConfig.language),
    maxResults: readPositiveNumber(searchConfig?.maxResults),
    timeoutSeconds: readPositiveNumber(searchConfig?.timeoutSeconds) ?? 30,
    cacheTtlMs:
      typeof cacheTtlMinutes === "number" && Number.isFinite(cacheTtlMinutes) && cacheTtlMinutes >= 0
        ? cacheTtlMinutes * 60_000
        : 15 * 60_000,
  };
}
