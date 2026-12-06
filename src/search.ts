import { createHash } from "node:crypto";
import {
  API_KEY_ENV,
  CREDENTIAL_PATH,
  ENGINES,
  PROVIDER_ID,
  isEngine,
  type Engine,
  type ResolvedSettings,
} from "./config.js";
import { PLUGIN_VERSION } from "./version.js";

export const API_BASE_URL = "https://api.autom.dev";
export const MAX_COUNT = 10;
export const DEFAULT_COUNT = 5;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 100;
const SIGNUP_URL = "https://app.autom.dev";
const DOCS_URL = "https://github.com/automdev/openclaw-autom#readme";

const ENGINE_PATHS: Record<Engine, string> = {
  google: "/v1/google/search",
  bing: "/v1/bing/search",
  brave: "/v1/brave/search",
  duckduckgo: "/v1/duckduckgo/search",
};

const ENGINE_LABELS: Record<Engine, string> = {
  google: "Google",
  bing: "Bing",
  brave: "Brave",
  duckduckgo: "DuckDuckGo",
};

const FRESHNESS_VALUES = ["day", "week", "month", "year"] as const;
type Freshness = (typeof FRESHNESS_VALUES)[number];
const GOOGLE_QDR: Record<Freshness, string> = { day: "d", week: "w", month: "m", year: "y" };

const COUNTRY_RE = /^[a-z]{2}$/i;
const LANGUAGE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/i;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type SearchResult = {
  title: string;
  url: string;
  snippet?: string;
  published?: string;
  siteName?: string;
};

type Payload = Record<string, unknown>;

function failure(error: string, message: string, extra: Payload = {}): Payload {
  return { error, message, docs: DOCS_URL, ...extra };
}

class InputError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function readString(args: Payload, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new InputError(`invalid_${key}`, `${key} must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function readCount(args: Payload): number | undefined {
  const value = args.count;
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const count = typeof value === "string" ? Number(value) : value;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
    throw new InputError("invalid_count", `count must be an integer from 1 to ${MAX_COUNT}.`);
  }
  return count;
}

function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) {
    return false;
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function readIsoDate(args: Payload, key: "date_after" | "date_before"): string | undefined {
  const value = readString(args, key);
  if (!value) {
    return undefined;
  }
  if (!isValidIsoDate(value)) {
    throw new InputError("invalid_date", `${key} must be a valid date in YYYY-MM-DD format.`);
  }
  return value;
}

/** Google's custom date range uses M/D/YYYY. */
function toGoogleDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${Number(month)}/${Number(day)}/${year}`;
}

export type SearchRequest = {
  engine: Engine;
  query: string;
  count: number;
  params: Record<string, string>;
};

/** Validate tool arguments and build the Autom request. Throws InputError. */
export function buildRequest(args: Payload, settings: ResolvedSettings): SearchRequest {
  const query = readString(args, "query");
  if (!query) {
    throw new InputError("missing_query", "query must be a non-empty string.");
  }

  const rawEngine = readString(args, "engine")?.toLowerCase();
  if (rawEngine !== undefined && !isEngine(rawEngine)) {
    throw new InputError("invalid_engine", `engine must be one of ${ENGINES.join(", ")}.`);
  }
  const engine: Engine = rawEngine ?? settings.engine;

  const requestedCount = readCount(args);
  const configuredCount =
    settings.maxResults !== undefined ? Math.min(MAX_COUNT, Math.max(1, Math.floor(settings.maxResults))) : undefined;
  const count = requestedCount ?? configuredCount ?? DEFAULT_COUNT;

  const country = readString(args, "country") ?? settings.country;
  if (country !== undefined && !COUNTRY_RE.test(country)) {
    throw new InputError("invalid_country", "country must be a 2-letter country code, for example us or de.");
  }
  const language = readString(args, "language") ?? settings.language;
  if (language !== undefined && !LANGUAGE_RE.test(language)) {
    throw new InputError("invalid_language", "language must be a language code, for example en, de or en-gb.");
  }

  const rawFreshness = readString(args, "freshness")?.toLowerCase();
  const freshness = FRESHNESS_VALUES.find((value) => value === rawFreshness);
  if (rawFreshness !== undefined && !freshness) {
    throw new InputError("invalid_freshness", 'freshness must be one of "day", "week", "month" or "year".');
  }
  const dateAfter = readIsoDate(args, "date_after");
  const dateBefore = readIsoDate(args, "date_before");
  if (dateAfter && dateBefore && dateAfter > dateBefore) {
    throw new InputError("invalid_date_range", "date_after must be earlier than or equal to date_before.");
  }
  if (freshness && (dateAfter || dateBefore)) {
    throw new InputError(
      "conflicting_time_filters",
      "freshness cannot be combined with date_after or date_before. Use one time filter.",
    );
  }
  if (engine !== "google" && (freshness || dateAfter || dateBefore)) {
    const filter = freshness ? "freshness" : "date_after/date_before";
    throw new InputError(
      freshness ? "unsupported_freshness" : "unsupported_date_filter",
      `${filter} filtering is not supported with the ${ENGINE_LABELS[engine]} engine of Autom. Use engine "google" for time filters.`,
    );
  }

  const params: Record<string, string> = { query };
  if (engine === "bing") {
    // Bing takes cc (country) or mkt (market, language-COUNTRY), never both, and no hl.
    if (language) {
      const [base, region] = language.toLowerCase().split("-");
      const market = region ?? country;
      if (!market || !COUNTRY_RE.test(market)) {
        throw new InputError(
          "unsupported_language",
          "The Bing engine of Autom needs a country with language (it searches a market such as en-US). Add country, or use language with a region such as en-gb.",
        );
      }
      params.mkt = `${base}-${market.toUpperCase()}`;
    } else if (country) {
      params.cc = country.toUpperCase();
    }
  } else {
    if (country) {
      params.gl = country.toLowerCase();
    }
    if (language) {
      params.hl = language.toLowerCase();
    }
  }

  if (engine === "google") {
    if (freshness) {
      params.tbs = `qdr:${GOOGLE_QDR[freshness]}`;
    } else if (dateAfter || dateBefore) {
      const range = ["cdr:1"];
      if (dateAfter) {
        range.push(`cd_min:${toGoogleDate(dateAfter)}`);
      }
      if (dateBefore) {
        range.push(`cd_max:${toGoogleDate(dateBefore)}`);
      }
      params.tbs = range.join(",");
    }
  }

  return { engine, query, count, params };
}

export function buildUrl(request: SearchRequest): string {
  const url = new URL(ENGINE_PATHS[request.engine], API_BASE_URL);
  for (const [key, value] of Object.entries(request.params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

const RELATIVE_DATE_RE = /^(\d+)\s+(minute|min|hour|day|week)s?\s+ago$/i;
const RELATIVE_UNIT_MS: Record<string, number> = {
  minute: 60_000,
  min: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
};

/** Turn a result date ("2026-03-05", "Mar 5, 2026", "2 days ago") into YYYY-MM-DD when it is exact enough. */
export function toPublishedDate(value: unknown, now: Date = new Date()): string | undefined {
  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }
  const text = value.trim();
  const relative = RELATIVE_DATE_RE.exec(text);
  if (relative) {
    const unit = RELATIVE_UNIT_MS[relative[2]!.toLowerCase()]!;
    return new Date(now.getTime() - Number(relative[1]) * unit).toISOString().slice(0, 10);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    return isValidIsoDate(text.slice(0, 10)) ? text.slice(0, 10) : undefined;
  }
  if (!/\b\d{4}\b/.test(text)) {
    return undefined;
  }
  const parsed = Date.parse(`${text} UTC`);
  if (Number.isNaN(parsed)) {
    return undefined;
  }
  return new Date(parsed).toISOString().slice(0, 10);
}

function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Map `organic_results` to the OpenClaw web_search result shape. */
export function mapOrganicResults(body: Payload, count: number, now?: Date): SearchResult[] {
  const items = Array.isArray(body.organic_results) ? body.organic_results : [];
  const results: SearchResult[] = [];
  for (const item of items) {
    if (results.length >= count) {
      break;
    }
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const row = item as Payload;
    const url = nonEmpty(row.link);
    if (!url || !/^https?:\/\//i.test(url)) {
      continue;
    }
    const result: SearchResult = { title: nonEmpty(row.title) ?? hostnameOf(url) ?? url, url };
    const snippet = nonEmpty(row.snippet);
    if (snippet) {
      result.snippet = snippet;
    }
    const published = toPublishedDate(row.date, now);
    if (published) {
      result.published = published;
    }
    const siteName = nonEmpty(row.source) ?? nonEmpty(row.domain) ?? hostnameOf(url);
    if (siteName) {
      result.siteName = siteName;
    }
    results.push(result);
  }
  return results;
}

function readErrorMessage(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const error = (body as Payload).error;
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  if (typeof error === "object" && error !== null) {
    const message = (error as Payload).message;
    return typeof message === "string" && message.trim() ? message.trim() : undefined;
  }
  return undefined;
}

async function readBody(response: Response): Promise<string> {
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error(`response is larger than ${MAX_RESPONSE_BYTES} bytes`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

type CacheEntry = { expiresAt: number; payload: Payload };
const cache = new Map<string, CacheEntry>();

function cacheKey(apiKey: string, request: SearchRequest): string {
  const keyHash = createHash("sha256").update(apiKey).digest("hex");
  return JSON.stringify([keyHash, request.engine, request.count, request.params]);
}

function readCache(key: string, now: number): Payload | undefined {
  const entry = cache.get(key);
  if (!entry) {
    return undefined;
  }
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return undefined;
  }
  return { ...entry.payload, cached: true };
}

function writeCache(key: string, payload: Payload, ttlMs: number, now: number): void {
  if (ttlMs <= 0) {
    return;
  }
  cache.delete(key);
  cache.set(key, { expiresAt: now + ttlMs, payload });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    cache.delete(oldest);
  }
}

export function clearSearchCache(): void {
  cache.clear();
}

export type ExecuteOptions = {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

export async function executeAutomSearch(
  args: Payload,
  settings: ResolvedSettings,
  options: ExecuteOptions = {},
): Promise<Payload> {
  const { signal } = options;
  signal?.throwIfAborted();

  if (settings.apiKey === null) {
    return failure(
      "unresolved_autom_api_key",
      `The Autom API key at ${CREDENTIAL_PATH} is a secret reference that could not be resolved. Check the secret provider, or set ${API_KEY_ENV} in the Gateway environment.`,
    );
  }
  if (!settings.apiKey) {
    return failure(
      "missing_autom_api_key",
      `web_search (autom) needs an Autom API key. Run \`openclaw configure --section web\` to store it, or set ${API_KEY_ENV} in the Gateway environment. Create a key at ${SIGNUP_URL}.`,
    );
  }

  let request: SearchRequest;
  try {
    request = buildRequest(args, settings);
  } catch (error) {
    if (error instanceof InputError) {
      return failure(error.code, error.message);
    }
    throw error;
  }

  const clock = options.now ?? (() => new Date());
  const key = cacheKey(settings.apiKey, request);
  const cached = readCache(key, clock().getTime());
  if (cached) {
    return cached;
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutSignal = AbortSignal.timeout(Math.round(settings.timeoutSeconds * 1000));
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const started = Date.now();

  let response: Response;
  let text: string;
  try {
    response = await fetchImpl(buildUrl(request), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": `openclaw-autom/${PLUGIN_VERSION}`,
        "x-api-key": settings.apiKey,
      },
      // The key must never follow a redirect to another host.
      redirect: "error",
      signal: requestSignal,
    });
    text = await readBody(response);
  } catch (error) {
    signal?.throwIfAborted();
    if (timeoutSignal.aborted) {
      return failure("autom_timeout", `The Autom API did not answer within ${settings.timeoutSeconds} seconds.`);
    }
    const detail = error instanceof Error ? error.message : String(error);
    return failure("autom_network_error", `Could not reach the Autom API: ${detail}`);
  }
  signal?.throwIfAborted();

  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = undefined;
  }

  if (!response.ok) {
    const message = readErrorMessage(body) ?? `request returned HTTP ${response.status}`;
    const hint =
      response.status === 401
        ? ` Check the key at ${SIGNUP_URL}.`
        : response.status === 402
          ? ` Your Autom credits are used up; see ${SIGNUP_URL}.`
          : "";
    return failure("autom_api_error", `Autom API error (${response.status}): ${message}.${hint}`, {
      status: response.status,
    });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return failure("autom_invalid_response", "The Autom API returned a response that is not a JSON object.");
  }
  const softError = readErrorMessage(body);
  if (softError) {
    return failure("autom_api_error", `Autom API error: ${softError}`);
  }

  const results = mapOrganicResults(body as Payload, request.count, clock());
  const payload: Payload = {
    query: request.query,
    provider: PROVIDER_ID,
    count: results.length,
    tookMs: Date.now() - started,
    results,
  };
  writeCache(key, payload, settings.cacheTtlMs, clock().getTime());
  return payload;
}
