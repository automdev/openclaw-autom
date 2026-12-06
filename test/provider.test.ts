import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/index.js";
import { createAutomWebSearchProvider, type WebSearchProviderPlugin } from "../src/provider.js";
import { clearSearchCache } from "../src/search.js";
import { PLUGIN_VERSION } from "../src/version.js";

const manifest = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

type Config = Parameters<NonNullable<WebSearchProviderPlugin["applySelectionConfig"]>>[0];

describe("plugin entry", () => {
  it("registers exactly one web search provider with the manifest id", () => {
    const registered: WebSearchProviderPlugin[] = [];
    const api = {
      registerWebSearchProvider: (provider: WebSearchProviderPlugin) => registered.push(provider),
    };
    plugin.register(api as never);
    expect(plugin.id).toBe(manifest.id);
    expect(registered.map((provider) => provider.id)).toEqual(manifest.contracts.webSearchProviders);
  });

  it("keeps package and manifest metadata aligned", () => {
    expect(pkg.name).toBe("@autom/openclaw-autom");
    expect(pkg.version).toBe(PLUGIN_VERSION);
    expect(pkg.openclaw.extensions).toEqual(["./dist/index.js"]);
    expect(pkg.openclaw.compat.pluginApi).toMatch(/^>=\d{4}\.\d+\.\d+$/);
    expect(pkg.openclaw.build.openclawVersion).toMatch(/^\d{4}\.\d+\.\d+$/);
    expect(pkg.repository.url).toContain("github.com/automdev/openclaw-autom");
    expect(manifest.categories).toEqual(["web"]);
    expect(manifest.recommendedPrompts.length).toBeLessThanOrEqual(3);
    for (const prompt of manifest.recommendedPrompts) {
      expect([...prompt].length).toBeLessThanOrEqual(128);
    }
    expect(manifest.setup.providers[0].envVars).toEqual(["AUTOM_API_KEY"]);
  });
});

describe("provider credentials", () => {
  const provider = createAutomWebSearchProvider();

  it("declares the credential path and env var", () => {
    expect(provider.credentialPath).toBe("plugins.entries.autom.config.webSearch.apiKey");
    expect(provider.inactiveSecretPaths).toEqual([provider.credentialPath]);
    expect(provider.envVars).toEqual(["AUTOM_API_KEY"]);
    expect(provider.signupUrl).toBe("https://app.autom.dev");
  });

  it("reads and writes the scoped search credential", () => {
    const searchConfig: Record<string, unknown> = {};
    provider.setCredentialValue(searchConfig, "k1");
    expect(searchConfig).toEqual({ autom: { apiKey: "k1" } });
    expect(provider.getCredentialValue(searchConfig)).toBe("k1");
    expect(provider.getCredentialValue({ apiKey: "top-level" })).toBeUndefined();
    expect(provider.getCredentialValue(undefined)).toBeUndefined();
  });

  it("reads and writes the plugin config credential", () => {
    const config = {} as Config;
    provider.setConfiguredCredentialValue?.(config, "k2");
    expect(config).toEqual({
      plugins: { entries: { autom: { enabled: true, config: { webSearch: { apiKey: "k2" } } } } },
    });
    expect(provider.getConfiguredCredentialValue?.(config)).toBe("k2");

    const disabled = { plugins: { entries: { autom: { enabled: false } } } } as unknown as Config;
    provider.setConfiguredCredentialValue?.(disabled, "k3");
    expect((disabled as never as { plugins: { entries: { autom: { enabled: boolean } } } }).plugins.entries.autom.enabled).toBe(
      false,
    );
  });

  it("enables and allowlists the plugin when selected", () => {
    const apply = provider.applySelectionConfig!;
    expect(apply({ plugins: { allow: ["brave"] } } as unknown as Config)).toEqual({
      plugins: { allow: ["brave", "autom"], entries: { autom: { enabled: true } } },
    });
    expect(apply({} as Config)).toEqual({ plugins: { entries: { autom: { enabled: true } } } });
    const denied = { plugins: { deny: ["autom"] } } as unknown as Config;
    expect(apply(denied)).toBe(denied);
    const off = { plugins: { enabled: false } } as unknown as Config;
    expect(apply(off)).toBe(off);
  });
});

describe("provider tool", () => {
  beforeEach(() => {
    clearSearchCache();
    vi.stubEnv("AUTOM_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("exposes a JSON schema with query required", () => {
    const tool = createAutomWebSearchProvider().createTool({})!;
    const parameters = tool.parameters as unknown as {
      required: string[];
      properties: Record<string, { enum?: string[] }>;
    };
    expect(parameters.required).toEqual(["query"]);
    expect(Object.keys(parameters.properties)).toEqual([
      "query",
      "count",
      "engine",
      "country",
      "language",
      "freshness",
      "date_after",
      "date_before",
    ]);
    expect(parameters.properties.engine!.enum).toEqual(["google", "bing", "brave", "duckduckgo"]);
  });

  it("searches with the plugin config key through global fetch", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      new Response(
        JSON.stringify({ organic_results: [{ link: "https://example.com/", title: "Example", snippet: "Hello" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tool = createAutomWebSearchProvider().createTool({
      config: { plugins: { entries: { autom: { config: { webSearch: { apiKey: "cfg-key", engine: "brave" } } } } } } as never,
      searchConfig: { cacheTtlMinutes: 0 },
    })!;
    const result = await tool.execute({ query: "example", country: "gb" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.autom.dev/v1/brave/search?query=example&gl=gb");
    expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("cfg-key");
    expect(result).toMatchObject({
      provider: "autom",
      query: "example",
      count: 1,
      results: [{ title: "Example", url: "https://example.com/", snippet: "Hello", siteName: "example.com" }],
    });
  });

  it("falls back to AUTOM_API_KEY", async () => {
    vi.stubEnv("AUTOM_API_KEY", "env-key");
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ organic_results: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const tool = createAutomWebSearchProvider().createTool({ searchConfig: { cacheTtlMinutes: 0 } })!;
    const result = await tool.execute({ query: "nothing" });
    expect((fetchMock.mock.calls[0]![1]?.headers as Record<string, string>)["x-api-key"]).toBe("env-key");
    expect(result).toMatchObject({ count: 0, results: [] });
  });

  it("returns the missing-key payload when nothing is configured", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const tool = createAutomWebSearchProvider().createTool({})!;
    const result = await tool.execute({ query: "q" });
    expect(result.error).toBe("missing_autom_api_key");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
