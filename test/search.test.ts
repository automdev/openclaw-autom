import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSettings, type ResolvedSettings } from "../src/config.js";
import {
  buildRequest,
  buildUrl,
  clearSearchCache,
  executeAutomSearch,
  mapOrganicResults,
  toPublishedDate,
} from "../src/search.js";

const TEST_KEY = "test-key";
const NOW = new Date("2026-12-06T12:00:00Z");

function settings(overrides: Partial<ResolvedSettings> = {}): ResolvedSettings {
  return {
    apiKey: TEST_KEY,
    engine: "google",
    timeoutSeconds: 30,
    cacheTtlMs: 0,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const GOOGLE_BODY = {
  search_parameters: { query: "airbus" },
  organic_results: [
    {
      link: "https://www.airbus.com/en",
      title: "Airbus: Pioneering sustainable aerospace",
      domain: "www.airbus.com",
      source: "Airbus",
      snippet: "Airbus designs, manufactures and delivers commercial aircraft.",
      position: 1,
      date: "Mar 5, 2026",
    },
    {
      link: "https://en.wikipedia.org/wiki/Airbus",
      title: "Airbus - Wikipedia",
      domain: "en.wikipedia.org",
      snippet: "Airbus SE is a European aerospace corporation.",
      position: 2,
      date: "2 days ago",
    },
    { link: "javascript:alert(1)", title: "bad", position: 3 },
    { title: "no link", position: 4 },
    {
      link: "https://www.reuters.com/business/aerospace-defense/",
      title: "Aerospace & Defense | Reuters",
      snippet: "Latest aerospace news.",
      position: 5,
    },
  ],
  pagination: { current: 1, next: 2, has_next_page: true },
};

describe("buildRequest", () => {
  it("maps a plain Google query", () => {
    const request = buildRequest({ query: "  airbus  " }, settings());
    expect(request).toEqual({ engine: "google", query: "airbus", count: 5, params: { query: "airbus" } });
    expect(buildUrl(request)).toBe("https://api.autom.dev/v1/google/search?query=airbus");
  });

  it("maps country and language to gl and hl for Google, Brave and DuckDuckGo", () => {
    for (const engine of ["google", "brave", "duckduckgo"] as const) {
      const request = buildRequest({ query: "q", engine, country: "DE", language: "DE" }, settings());
      expect(request.params).toEqual({ query: "q", gl: "de", hl: "de" });
    }
    expect(buildUrl(buildRequest({ query: "q", engine: "brave" }, settings()))).toBe(
      "https://api.autom.dev/v1/brave/search?query=q",
    );
    expect(buildUrl(buildRequest({ query: "q", engine: "duckduckgo" }, settings()))).toBe(
      "https://api.autom.dev/v1/duckduckgo/search?query=q",
    );
  });

  it("sends cc to Bing, never gl, hl or page", () => {
    const request = buildRequest({ query: "q", engine: "bing", country: "fr" }, settings());
    expect(request.params).toEqual({ query: "q", cc: "FR" });
    const url = buildUrl(request);
    expect(url).toBe("https://api.autom.dev/v1/bing/search?query=q&cc=FR");
    expect(url).not.toMatch(/[?&](gl|hl|page)=/);
  });

  it("turns Bing language into a market", () => {
    expect(buildRequest({ query: "q", engine: "bing", country: "us", language: "en" }, settings()).params).toEqual({
      query: "q",
      mkt: "en-US",
    });
    expect(buildRequest({ query: "q", engine: "bing", language: "en-gb" }, settings()).params).toEqual({
      query: "q",
      mkt: "en-GB",
    });
    expect(() => buildRequest({ query: "q", engine: "bing", language: "en" }, settings())).toThrow(
      /needs a country/,
    );
  });

  it("maps freshness to Google tbs", () => {
    expect(buildRequest({ query: "q", freshness: "day" }, settings()).params.tbs).toBe("qdr:d");
    expect(buildRequest({ query: "q", freshness: "Week" }, settings()).params.tbs).toBe("qdr:w");
    expect(buildRequest({ query: "q", freshness: "month" }, settings()).params.tbs).toBe("qdr:m");
    expect(buildRequest({ query: "q", freshness: "year" }, settings()).params.tbs).toBe("qdr:y");
  });

  it("maps a date range to Google tbs", () => {
    expect(
      buildRequest({ query: "q", date_after: "2026-01-05", date_before: "2026-02-28" }, settings()).params.tbs,
    ).toBe("cdr:1,cd_min:1/5/2026,cd_max:2/28/2026");
    expect(buildRequest({ query: "q", date_after: "2026-01-05" }, settings()).params.tbs).toBe(
      "cdr:1,cd_min:1/5/2026",
    );
    expect(buildRequest({ query: "q", date_before: "2025-12-31" }, settings()).params.tbs).toBe(
      "cdr:1,cd_max:12/31/2025",
    );
  });

  it("rejects time filters on engines that do not support them", () => {
    for (const engine of ["bing", "brave", "duckduckgo"]) {
      expect(() => buildRequest({ query: "q", engine, freshness: "day" }, settings())).toThrow(
        /freshness filtering is not supported/,
      );
      expect(() => buildRequest({ query: "q", engine, date_after: "2026-01-01" }, settings())).toThrow(
        /date_after\/date_before filtering is not supported/,
      );
    }
  });

  it("validates arguments", () => {
    expect(() => buildRequest({}, settings())).toThrow(/query must be a non-empty string/);
    expect(() => buildRequest({ query: "   " }, settings())).toThrow(/query/);
    expect(() => buildRequest({ query: 3 }, settings())).toThrow(/query must be a string/);
    expect(() => buildRequest({ query: "q", count: 0 }, settings())).toThrow(/count must be an integer from 1 to 10/);
    expect(() => buildRequest({ query: "q", count: 11 }, settings())).toThrow(/count/);
    expect(() => buildRequest({ query: "q", count: 2.5 }, settings())).toThrow(/count/);
    expect(() => buildRequest({ query: "q", engine: "yahoo" }, settings())).toThrow(/engine must be one of/);
    expect(() => buildRequest({ query: "q", country: "usa" }, settings())).toThrow(/country/);
    expect(() => buildRequest({ query: "q", language: "english" }, settings())).toThrow(/language/);
    expect(() => buildRequest({ query: "q", freshness: "hour" }, settings())).toThrow(/freshness must be/);
    expect(() => buildRequest({ query: "q", date_after: "2026-02-30" }, settings())).toThrow(/YYYY-MM-DD/);
    expect(() => buildRequest({ query: "q", date_after: "05/01/2026" }, settings())).toThrow(/YYYY-MM-DD/);
    expect(() =>
      buildRequest({ query: "q", date_after: "2026-03-01", date_before: "2026-02-01" }, settings()),
    ).toThrow(/earlier than or equal/);
    expect(() => buildRequest({ query: "q", freshness: "day", date_after: "2026-03-01" }, settings())).toThrow(
      /cannot be combined/,
    );
  });

  it("uses count, then the configured maxResults, then 5", () => {
    expect(buildRequest({ query: "q", count: 3 }, settings({ maxResults: 8 })).count).toBe(3);
    expect(buildRequest({ query: "q", count: "7" }, settings()).count).toBe(7);
    expect(buildRequest({ query: "q" }, settings({ maxResults: 8 })).count).toBe(8);
    expect(buildRequest({ query: "q" }, settings({ maxResults: 50 })).count).toBe(10);
    expect(buildRequest({ query: "q" }, settings()).count).toBe(5);
  });

  it("falls back to configured engine, country and language", () => {
    const request = buildRequest({ query: "q" }, settings({ engine: "brave", country: "fr", language: "fr" }));
    expect(request.engine).toBe("brave");
    expect(request.params).toEqual({ query: "q", gl: "fr", hl: "fr" });
    expect(buildRequest({ query: "q", engine: "google" }, settings({ engine: "brave" })).engine).toBe("google");
  });
});

describe("mapOrganicResults", () => {
  it("keeps http(s) results, maps fields and honours count", () => {
    const results = mapOrganicResults(GOOGLE_BODY, 10, NOW);
    expect(results).toEqual([
      {
        title: "Airbus: Pioneering sustainable aerospace",
        url: "https://www.airbus.com/en",
        snippet: "Airbus designs, manufactures and delivers commercial aircraft.",
        published: "2026-03-05",
        siteName: "Airbus",
      },
      {
        title: "Airbus - Wikipedia",
        url: "https://en.wikipedia.org/wiki/Airbus",
        snippet: "Airbus SE is a European aerospace corporation.",
        published: "2026-12-04",
        siteName: "en.wikipedia.org",
      },
      {
        title: "Aerospace & Defense | Reuters",
        url: "https://www.reuters.com/business/aerospace-defense/",
        snippet: "Latest aerospace news.",
        siteName: "www.reuters.com",
      },
    ]);
    expect(mapOrganicResults(GOOGLE_BODY, 1, NOW)).toHaveLength(1);
  });

  it("handles a missing or empty organic_results", () => {
    expect(mapOrganicResults({}, 5)).toEqual([]);
    expect(mapOrganicResults({ organic_results: [] }, 5)).toEqual([]);
    expect(mapOrganicResults({ organic_results: "nope" }, 5)).toEqual([]);
  });
});

describe("toPublishedDate", () => {
  it("parses exact dates and short relative dates", () => {
    expect(toPublishedDate("2026-03-05", NOW)).toBe("2026-03-05");
    expect(toPublishedDate("2026-03-05T10:00:00Z", NOW)).toBe("2026-03-05");
    expect(toPublishedDate("Mar 5, 2026", NOW)).toBe("2026-03-05");
    expect(toPublishedDate("5 hours ago", NOW)).toBe("2026-12-06");
    expect(toPublishedDate("3 days ago", NOW)).toBe("2026-12-03");
    expect(toPublishedDate("1 week ago", NOW)).toBe("2026-11-29");
  });

  it("drops vague or invalid dates", () => {
    expect(toPublishedDate("2 months ago", NOW)).toBeUndefined();
    expect(toPublishedDate("yesterday", NOW)).toBeUndefined();
    expect(toPublishedDate("", NOW)).toBeUndefined();
    expect(toPublishedDate(undefined, NOW)).toBeUndefined();
    expect(toPublishedDate("2026-02-30", NOW)).toBeUndefined();
  });
});

describe("executeAutomSearch", () => {
  beforeEach(() => {
    clearSearchCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls the Autom API with the key header and returns mapped results", async () => {
    const fetchImpl = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => jsonResponse(GOOGLE_BODY));
    const result = await executeAutomSearch(
      { query: "airbus", count: 2, country: "us", language: "en", freshness: "week" },
      settings(),
      { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => NOW },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.autom.dev/v1/google/search?query=airbus&gl=us&hl=en&tbs=qdr%3Aw");
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("error");
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(TEST_KEY);
    expect(headers.Accept).toBe("application/json");
    expect(headers["User-Agent"]).toMatch(/^openclaw-autom\/\d+\.\d+\.\d+$/);

    expect(result).toMatchObject({ query: "airbus", provider: "autom", count: 2 });
    expect(typeof result.tookMs).toBe("number");
    expect((result.results as unknown[]).length).toBe(2);
  });

  it("returns a missing-key error without calling the API", async () => {
    const fetchImpl = vi.fn();
    const result = await executeAutomSearch({ query: "q" }, settings({ apiKey: undefined }), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.error).toBe("missing_autom_api_key");
    expect(String(result.message)).toContain("AUTOM_API_KEY");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports an unresolved secret reference", async () => {
    const result = await executeAutomSearch({ query: "q" }, settings({ apiKey: null }), {
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(result.error).toBe("unresolved_autom_api_key");
  });

  it("returns argument errors without calling the API", async () => {
    const fetchImpl = vi.fn();
    const result = await executeAutomSearch({ query: "q", engine: "bing", freshness: "day" }, settings(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.error).toBe("unsupported_freshness");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [401, { error: "Invalid API key" }, /Autom API error \(401\): Invalid API key\. Check the key/],
    [402, { error: "Payment required" }, /\(402\): Payment required\. Your Autom credits are used up/],
    [500, { error: "Internal Error" }, /\(500\): Internal Error\./],
    [400, { error: { code: "bad_request", message: "query is required" } }, /\(400\): query is required\./],
    [503, "<html>down</html>", /\(503\): request returned HTTP 503\./],
  ])("maps HTTP %s errors", async (status, body, message) => {
    const fetchImpl = vi.fn(async () =>
      typeof body === "string" ? new Response(body, { status }) : jsonResponse(body, status),
    );
    const result = await executeAutomSearch({ query: "q" }, settings(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.error).toBe("autom_api_error");
    expect(result.status).toBe(status);
    expect(String(result.message)).toMatch(message);
  });

  it("treats an error field in a 200 body as an error", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "Upstream engine failed" }));
    const result = await executeAutomSearch({ query: "q" }, settings(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toMatchObject({ error: "autom_api_error", message: "Autom API error: Upstream engine failed" });
  });

  it("rejects a body that is not JSON", async () => {
    const fetchImpl = vi.fn(async () => new Response("not json", { status: 200 }));
    const result = await executeAutomSearch({ query: "q" }, settings(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.error).toBe("autom_invalid_response");
  });

  it("reports network failures", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const result = await executeAutomSearch({ query: "q" }, settings(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toMatchObject({ error: "autom_network_error", message: "Could not reach the Autom API: fetch failed" });
  });

  it("reports a timeout", async () => {
    const fetchImpl = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const result = await executeAutomSearch({ query: "q" }, settings({ timeoutSeconds: 0.05 }), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.error).toBe("autom_timeout");
  });

  it("rethrows when the caller cancels", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const pending = executeAutomSearch({ query: "q" }, settings(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      signal: controller.signal,
    });
    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
  });

  it("caches successful results for the configured TTL only", async () => {
    let now = NOW.getTime();
    const fetchImpl = vi.fn(async () => jsonResponse(GOOGLE_BODY));
    const options = { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => new Date(now) };
    const cachedSettings = settings({ cacheTtlMs: 60_000 });

    const first = await executeAutomSearch({ query: "airbus" }, cachedSettings, options);
    const second = await executeAutomSearch({ query: "airbus" }, cachedSettings, options);
    expect(first.cached).toBeUndefined();
    expect(second.cached).toBe(true);
    expect(second.results).toEqual(first.results);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await executeAutomSearch({ query: "airbus", engine: "bing" }, cachedSettings, options);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    now += 61_000;
    await executeAutomSearch({ query: "airbus" }, cachedSettings, options);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does not cache errors", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "Internal Error" }, 500));
    const options = { fetchImpl: fetchImpl as unknown as typeof fetch };
    await executeAutomSearch({ query: "q" }, settings({ cacheTtlMs: 60_000 }), options);
    await executeAutomSearch({ query: "q" }, settings({ cacheTtlMs: 60_000 }), options);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("resolveSettings", () => {
  it("prefers the plugin config key, then the scoped key, then AUTOM_API_KEY", () => {
    const env = { AUTOM_API_KEY: "from-env" };
    const config = { plugins: { entries: { autom: { config: { webSearch: { apiKey: " from-plugin " } } } } } };
    const searchConfig = { autom: { apiKey: "from-scope" } };
    expect(resolveSettings(config, searchConfig, env).apiKey).toBe("from-plugin");
    expect(resolveSettings({}, searchConfig, env).apiKey).toBe("from-scope");
    expect(resolveSettings({}, undefined, env).apiKey).toBe("from-env");
    expect(resolveSettings({}, undefined, {}).apiKey).toBeUndefined();
  });

  it("flags an unresolved SecretRef", () => {
    const config = {
      plugins: { entries: { autom: { config: { webSearch: { apiKey: { source: "env", id: "X" } } } } } },
    };
    expect(resolveSettings(config, undefined, { AUTOM_API_KEY: "from-env" }).apiKey).toBeNull();
  });

  it("reads engine, country, language and shared search settings", () => {
    const config = {
      plugins: { entries: { autom: { config: { webSearch: { engine: "Bing", country: "fr", language: "fr" } } } } },
    };
    expect(
      resolveSettings(config, { maxResults: 7, timeoutSeconds: 12, cacheTtlMinutes: 0 }, {}),
    ).toEqual({
      apiKey: undefined,
      engine: "bing",
      country: "fr",
      language: "fr",
      maxResults: 7,
      timeoutSeconds: 12,
      cacheTtlMs: 0,
    });
    expect(resolveSettings({}, undefined, {})).toMatchObject({ engine: "google", timeoutSeconds: 30, cacheTtlMs: 900_000 });
    const unknownEngine = { plugins: { entries: { autom: { config: { webSearch: { engine: "yahoo" } } } } } };
    expect(resolveSettings(unknownEngine, undefined, {}).engine).toBe("google");
  });
});
