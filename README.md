<p align="center">
  <img src="assets/icon.png" alt="Autom" width="96" height="96">
</p>

# Autom web search for OpenClaw

An [OpenClaw](https://github.com/openclaw/openclaw) plugin that adds [Autom](https://autom.dev) as a `web_search` provider. Your agents get live search results from Google, Bing, Brave or DuckDuckGo through the Autom SERP API.

- Google by default, or Bing, Brave and DuckDuckGo: set a default engine, and the agent can pick another one per search.
- Country and language for every engine.
- Time filters on Google: past day, week, month or year, or a date range.
- Results come back as titles, URLs, snippets, site names and dates, in OpenClaw's standard `web_search` format.

## Install

```bash
openclaw plugins install @autom/openclaw-autom
```

The package is published on [ClawHub](https://clawhub.ai). Restart the Gateway after installing if it is running.

## Get an API key

1. Create an account at [app.autom.dev](https://app.autom.dev).
2. Copy your API key from the dashboard.

The free plan gives you 1,000 requests, no credit card needed. Each search costs 1 credit whatever the engine, and failed requests are not charged. See [autom.dev](https://autom.dev) for paid plans.

## Set up the key

Pick one of these.

Interactive setup, which stores the key in your OpenClaw config:

```bash
openclaw configure --section web
```

Choose **Autom** as the search provider and paste the key.

Environment variable on the Gateway host:

```bash
export AUTOM_API_KEY="your-key"
```

Or in your OpenClaw config (`~/.openclaw/openclaw.json`):

```json5
{
  plugins: {
    entries: {
      autom: {
        enabled: true,
        config: {
          webSearch: {
            apiKey: "your-key", // or a SecretRef
          },
        },
      },
    },
  },
  tools: {
    web: {
      search: {
        provider: "autom",
      },
    },
  },
}
```

The plugin looks for the key in this order: `plugins.entries.autom.config.webSearch.apiKey`, then `tools.web.search.autom.apiKey`, then `AUTOM_API_KEY`.

## Configuration

All settings live under `plugins.entries.autom.config.webSearch` and are optional apart from the key.

| Setting    | Default  | Description                                                                                  |
| ---------- | -------- | -------------------------------------------------------------------------------------------- |
| `apiKey`   | none     | Autom API key, as a string or a SecretRef.                                                   |
| `engine`   | `google` | Engine used when the agent does not pick one: `google`, `bing`, `brave` or `duckduckgo`.     |
| `country`  | none     | Default 2-letter country code, for example `us` or `de`.                                     |
| `language` | none     | Default language code, for example `en`, `de` or `pt-br`.                                    |

The shared `tools.web.search` settings apply too: `maxResults` (default number of results, up to 10), `timeoutSeconds` (default 30) and `cacheTtlMinutes` (default 15, `0` turns the cache off).

```json5
{
  plugins: {
    entries: {
      autom: {
        config: {
          webSearch: { engine: "google", country: "fr", language: "fr" },
        },
      },
    },
  },
  tools: {
    web: {
      search: { provider: "autom", maxResults: 5, timeoutSeconds: 30, cacheTtlMinutes: 15 },
    },
  },
}
```

## Tool parameters

| Parameter     | Engines | Description                                                                 |
| ------------- | ------- | --------------------------------------------------------------------------- |
| `query`       | all     | Search query (required). Google operators such as `site:` and quotes work.  |
| `count`       | all     | Number of results, 1 to 10. Default: `maxResults`, or 5.                    |
| `engine`      | all     | `google`, `bing`, `brave` or `duckduckgo`. Default: the configured engine.  |
| `country`     | all     | 2-letter country code.                                                      |
| `language`    | all     | Language code. With Bing, it needs a country or a region (see below).       |
| `freshness`   | Google  | `day`, `week`, `month` or `year`.                                           |
| `date_after`  | Google  | Only results on or after this date (`YYYY-MM-DD`).                          |
| `date_before` | Google  | Only results on or before this date (`YYYY-MM-DD`).                         |

What is not supported, so you know what to expect:

- Time filters (`freshness`, `date_after`, `date_before`) work with Google only. With another engine the search returns an `unsupported_freshness` or `unsupported_date_filter` error instead of silently ignoring the filter. `freshness` and a date range cannot be combined.
- Bing searches a country (`cc`) or a market such as `en-US` (`mkt`). A language alone is not enough for Bing: pass a country with it, or a language with a region such as `en-gb`.
- One search returns the first page of results, so at most 10. There is no pagination.
- `ui_lang`, `search_lang` and domain filters are not supported. On Google, `site:example.com` in the query does the job of a domain filter.
- Published dates come from the search engine. Exact dates and recent ones ("3 hours ago", "2 days ago") are passed on; vague ones ("2 months ago") are left out.

## Errors

Errors come back to the agent as a short message rather than an exception:

| Code                       | Meaning                                                              |
| -------------------------- | -------------------------------------------------------------------- |
| `missing_autom_api_key`    | No key configured. OpenClaw reports that web search is not set up.   |
| `unresolved_autom_api_key` | The key is a SecretRef that could not be resolved.                   |
| `autom_api_error`          | The API answered with an error, for example 401 (bad key) or 402 (no credits left). The API's own message is included. |
| `autom_timeout`            | No answer within `timeoutSeconds`.                                   |
| `autom_network_error`      | The API could not be reached.                                        |
| `invalid_*`, `unsupported_*`, `conflicting_time_filters` | A parameter was wrong or not supported by the chosen engine. |

## Privacy and security

The plugin sends your query, the filters above and your API key to `https://api.autom.dev` only. It does not follow redirects, so the key never goes to another host. It keeps a small in-memory cache of recent results, keyed by a hash of the API key, and nothing is written to disk.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

Tests mock `fetch` and never call the API. To try the packed plugin in a local OpenClaw:

```bash
npm pack --pack-destination /tmp
openclaw plugins install npm-pack:/tmp/autom-openclaw-autom-0.1.0.tgz --force
openclaw plugins inspect autom --runtime --json
```

## Links

- Autom: [autom.dev](https://autom.dev)
- Dashboard and API keys: [app.autom.dev](https://app.autom.dev)
- OpenClaw web search docs: [docs.openclaw.ai/tools/web](https://docs.openclaw.ai/tools/web)
- Issues: [github.com/automdev/openclaw-autom/issues](https://github.com/automdev/openclaw-autom/issues)

## License

MIT
