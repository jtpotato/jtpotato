# Capy usage TUI worker

A tiny Cloudflare Worker that pulls token usage from the official Capy API
(`GET /api/v1/usage/series`) and renders the last 7 UTC days as a TUI-style SVG:
box-drawing frame, monospace text, block-character bars, a sparkline, and summary
lines. The daily graph is made of text characters. Beneath it, a Voronoi treemap
of polygons shows the model mix, with each model's area proportional to its share
of input + output tokens over the same window (from `groupBy=item` usage rows).
Polygons carry monospace model labels and percentages where they fit, with a
compact swatch legend for cells too small for text.

- Endpoints: `GET /`, `/usage`, `/usage.svg` (also `HEAD`). Anything else is `404`; other methods are `405`.
- Data: daily UTC buckets, 7 days ending today. Total tokens = `inputTokens + outputTokens`; cache read tokens are shown separately.
- No KV, D1, Queues, Durable Objects, or cron triggers. Only one Worker secret and the built-in Workers Cache.

## Wire it up

You need Node 20+, a Cloudflare account, and a Capy API key from
[capy.ai/settings/api](https://capy.ai/settings/api). A project-limited key reads
usage for its projects only; a normal human key reads the whole organization.

```bash
cd worker
npm install
npx wrangler login
npx wrangler secret put CAPY_API_KEY   # paste the capy_... key
npm run deploy
```

Wrangler prints the deployed URL, for example:

```text
https://jtpotato-readme-worker.<your-subdomain>.workers.dev
```

Check it:

```bash
curl -I https://jtpotato-readme-worker.<your-subdomain>.workers.dev/usage.svg
curl -sS https://jtpotato-readme-worker.<your-subdomain>.workers.dev/usage.svg -o usage.svg
open usage.svg
```

The first request should return `200`, `Content-Type: image/svg+xml; charset=utf-8`,
and an `X-Usage-Generated-At` header.

## Embed it in the README

Once deployed, put the image URL in a README (or anywhere else that accepts an image):

```html
<img src="https://jtpotato-readme-worker.<your-subdomain>.workers.dev/usage.svg" alt="Capy token usage over the last 7 days" width="676" />
```

GitHub's image proxy (camo) and browsers cache the image too, which cuts requests
even further.

## Local development

```bash
cd worker
cp .dev.vars.example .dev.vars   # put your real CAPY_API_KEY in .dev.vars
npm run dev
# open http://localhost:8787/
```

`.dev.vars` is gitignored. `npm test` and `npm run typecheck` do not need a real
key; the tests mock the Capy API.

```bash
npm run check   # typecheck + unit tests
npm test
npm run typecheck
```

## Caching and free-tier behaviour

`wrangler.jsonc` turns on Workers Cache (`"cache": { "enabled": true }`), which is
available on every Workers plan including free. The response headers drive it:

| Response | `Cache-Control` | What happens |
| --- | --- | --- |
| Fresh usage SVG | `public, max-age=900, stale-while-revalidate=86400` | Served from Cloudflare's cache without running the Worker for 15 min. After that, stale is served immediately while the Worker refreshes in the background. |
| Last-good snapshot after a Capy API failure | `public, max-age=60, stale-while-revalidate=300` | Keeps showing the last snapshot and retries the API after 60s. Marked `X-Usage-Stale: 1`. |
| Error SVG when the API fails and nothing is cached | `public, max-age=30, stale-while-revalidate=300` | A short negative cache so an outage does not cause a burst of Capy API calls. Marked `X-Usage-Error: 1`. |
| Missing `CAPY_API_KEY` | `no-store` | Setup error shown in the TUI frame. |

What that means in practice:

- Capy API calls are bounded to roughly one refresh per 15 minutes per cache key
  (about 96/day), no matter how many people load the image. Workers Cache is
  tiered and collapses concurrent requests for the same key.
- Worker invocations are likewise only cache misses and background refreshes,
  plus occasional error retries — far below the free tier's 100,000 requests/day.
- Each invocation renders a small string (well under the free tier's 10 ms CPU
  limit) and makes one `GET /usage/series` request plus one `GET /usage` request.
- The last good SVG is also stored in the Workers Cache API for 24 hours as a
  fallback when the Capy API is unavailable, even after the edge cache expires.
- The Worker also returns `ETag` / `304 Not Modified` for conditional requests.

## Configuration

Edit the `vars` block in `wrangler.jsonc`, then run `npm run deploy` again:

| Variable | Default | Notes |
| --- | --- | --- |
| `CAPY_API_BASE` | `https://api.capy.ai/api/v1` | Official Capy API base URL. |
| `CACHE_MAX_AGE_SECONDS` | `900` | How long a rendered SVG is fresh. Clamped to 30–86400. Lower = fresher, more API calls. |
| `CACHE_STALE_SECONDS` | `86400` | `stale-while-revalidate` window and last-good backup TTL. Clamped to 60–604800. |

The API key is a secret, not a var: manage it with `wrangler secret put CAPY_API_KEY`
(or **Workers & Pages → jtpotato-readme-worker → Settings → Variables and Secrets** in the
Cloudflare dashboard). A new Worker version also gets a fresh Workers Cache key,
so layout changes take effect on deploy; bump `BACKUP_CACHE_PATH` in `src/index.ts`
if you ever need to invalidate the fallback snapshot too.

## Custom domain (optional)

In the Cloudflare dashboard, open **Workers & Pages → jtpotato-readme-worker → Settings →
Domains & Routes** and add a Custom Domain or Route, or add a `routes` entry to
`wrangler.jsonc`, for example:

```jsonc
"routes": [
  { "pattern": "capy-usage.example.com", "custom_domain": true }
]
```

Workers Cache follows the Worker, so it works on `workers.dev` and custom domains
alike; no zone Cache Rules are needed.

## API details

The Worker calls:

```text
GET https://api.capy.ai/api/v1/usage/series
  ?from=<start of 6 days ago, UTC>&to=<start of tomorrow, UTC>
  &granularity=day&limit=1000
Authorization: Bearer <CAPY_API_KEY>

GET https://api.capy.ai/api/v1/usage/series
  ?from=<start of 6 days ago, UTC>&to=<start of tomorrow, UTC>
  &granularity=day&groupBy=item&limit=1000
Authorization: Bearer <CAPY_API_KEY>
```

It follows `cursor` pages until `cursor` is null (with a page cap and cursor loop
guard), sums `tokens.inputTokens`, `tokens.outputTokens`, `tokens.cacheReadTokens`,
and `tokens.cacheWriteTokens` per `start` day, and fills days with no rows as zero.
The item-grouped series supplies the `itemType=llm` rows for the model treemap; it
uses `inputTokens + outputTokens` per model and falls back to the daily graph alone
if that request fails. A `429`, `503`, or 5xx gets one short retry; `401` and other
errors fail immediately.

Because buckets are UTC days, a Melbourne day boundary falls in the middle of a
UTC bucket; the title says `UTC` so the graph is unambiguous.
