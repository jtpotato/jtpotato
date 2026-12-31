# Capy usage TUI worker

A tiny Cloudflare Worker that renders two TUI-style SVGs for a README:

- **Usage** (`/usage.svg`): pulls token usage from the official Capy API
  (`GET /api/v1/usage/series`) and renders the last 7 UTC days as a terminal graph:
  box-drawing frame, monospace text, block-character bars, a sparkline, and summary
  lines. The daily graph is made of text characters. Beneath it, a Voronoi treemap
  of polygons shows the model mix, with each model's area proportional to its share
  of input + output tokens over the same window (from `groupBy=item` usage rows).
  Polygons carry monospace model labels and percentages where they fit, with a
  compact swatch legend for cells too small for text. The frame header shows the
  UTC time the SVG was generated (`last 7 days · updated 30 Dec 2026 02:05 UTC`).
- **Neofetch** (`/neofetch.svg`): a terminal-style SVG with a `neofetch` command
  line. The output shows the GitHub profile avatar rasterised into a 36×36 pixel
  mosaic, alongside GitHub profile stats (name, location, website, join date, repos,
  gists, followers, following, total stars, top repo, top language, all-time
  commits, and lines added/removed across merged pull requests), split into two
  columns when there are enough stats. It reads public GitHub data, so it works
  without any Capy key.

- Endpoints: `GET /`, `/usage`, `/usage.svg` (Capy usage) and `/neofetch`, `/neofetch.svg` (GitHub neofetch); all also answer `HEAD`. Anything else is `404`; other methods are `405`.
- Data: usage uses daily UTC buckets, 7 days ending today. Total tokens = `inputTokens + outputTokens`; cache read tokens are shown separately. Neofetch uses `GET /users/{user}`, `GET /users/{user}/repos`, and the avatar image.
- No KV, D1, Queues, Durable Objects, or cron triggers. Only the built-in Workers Cache, plus optional `CAPY_API_KEY` and `GITHUB_TOKEN` secrets.

## Wire it up

You need Node 20+, a Cloudflare account, and a Capy API key from
[capy.ai/settings/api](https://capy.ai/settings/api). A project-limited key reads
usage for its projects only; a normal human key reads the whole organization.

```bash
cd worker
npm install
npx wrangler login
npx wrangler secret put CAPY_API_KEY   # paste the capy_... key
npx wrangler secret put GITHUB_TOKEN   # optional: avoids GitHub's 60 req/hr anonymous limit
npm run deploy
```

The neofetch endpoint works without `GITHUB_TOKEN`, but unauthenticated GitHub API
calls are limited to 60 requests per hour per IP (and shared Cloudflare egress IPs
often hit that limit), so set a token for reliable rendering. A token raises the
limit to 5,000/hour and also unlocks the GraphQL-only `Lines` stat.

### Creating `GITHUB_TOKEN`

Create one under **GitHub → Settings → Developer settings → Personal access tokens**:

- **Fine-grained token** (recommended):
  [Settings → Personal access tokens → Fine-grained tokens](https://github.com/settings/personal-access-tokens/new).
  Under **Repository access**, pick **Public repositories (read-only)** for public
  stats, or **All repositories** with **Contents: Read-only** if you also want
  private commits, PRs, and contributions counted. No account permissions are
  needed.
- **Classic token**:
  [Settings → Personal access tokens → Tokens (classic)](https://github.com/settings/tokens/new).
  Leave all scopes unchecked for public stats only; tick `repo` if you want private
  activity included (classic tokens have no read-only repo scope).

Then run `cd worker && npx wrangler secret put GITHUB_TOKEN` and paste the token at
the prompt. It is stored as an encrypted Worker secret and only sent to
`api.github.com` and the avatar host.

Wrangler prints the deployed URL, for example:

```text
https://jtpotato-readme-worker.<your-subdomain>.workers.dev
```

Check it:

```bash
curl -I https://jtpotato-readme-worker.<your-subdomain>.workers.dev/usage.svg
curl -sS https://jtpotato-readme-worker.<your-subdomain>.workers.dev/usage.svg -o usage.svg
open usage.svg

curl -sS https://jtpotato-readme-worker.<your-subdomain>.workers.dev/neofetch.svg -o neofetch.svg
open neofetch.svg
```

The first request should return `200`, `Content-Type: image/svg+xml; charset=utf-8`,
and an `X-Usage-Generated-At` (or `X-Neofetch-Generated-At`) header.

## Embed it in the README

Once deployed, put the image URL in a README (or anywhere else that accepts an image):

```html
<img src="https://jtpotato-readme-worker.<your-subdomain>.workers.dev/usage.svg" alt="Capy token usage over the last 7 days" width="1120" />
<img src="https://jtpotato-readme-worker.<your-subdomain>.workers.dev/neofetch.svg" alt="GitHub profile as neofetch output" width="1120" />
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
| Fresh SVG | `public, max-age=900, stale-while-revalidate=600` | Served from Cloudflare's cache without running the Worker for 15 min. After that, stale is served immediately while the Worker refreshes in the background. `max-age + stale-while-revalidate` is capped at 59 min so GitHub's camo proxy never holds an image for more than an hour. |
| Last-good snapshot after an API failure | `public, max-age=60, stale-while-revalidate=300` | Keeps showing the last snapshot and retries the API after 60s. Marked `X-Usage-Stale: 1` or `X-Neofetch-Stale: 1`. |
| Error SVG when the API fails and nothing is cached | `public, max-age=30, stale-while-revalidate=300` | A short negative cache so an outage does not cause a burst of API calls. Marked `X-Usage-Error: 1` or `X-Neofetch-Error: 1`. |
| Missing `CAPY_API_KEY` (usage only) | `no-store` | Setup error shown in the TUI frame. |

What that means in practice:

- Capy API calls are bounded to roughly one refresh per 15 minutes per cache key
  (about 96/day), no matter how many people load the image. Workers Cache is
  tiered and collapses concurrent requests for the same key.
- Worker invocations are likewise only cache misses and background refreshes,
  plus occasional error retries — far below the free tier's 100,000 requests/day.
- Each usage invocation renders a small string (well under the free tier's 10 ms CPU
  limit) and makes one `GET /usage/series` request plus one `GET /usage` request.
- Each neofetch invocation makes GitHub REST calls (profile, repos up to three
  pages, commit search), up to three GraphQL pages when `GITHUB_TOKEN` is set, and
  one avatar image fetch, then decodes the JPEG/PNG with pure-JS code before
  rasterising it to 36×36 pixels.
- The last good SVG for each endpoint is also stored in the Workers Cache API for
  24 hours as a fallback when the upstream API is unavailable, even after the edge
  cache expires.
- The Worker also returns `ETag` / `304 Not Modified` for conditional requests.

## Configuration

Edit the `vars` block in `wrangler.jsonc`, then run `npm run deploy` again:

| Variable | Default | Notes |
| --- | --- | --- |
| `CAPY_API_BASE` | `https://api.capy.ai/api/v1` | Official Capy API base URL. |
| `GITHUB_USER` | `jtpotato` | GitHub login rendered by `/neofetch`. |
| `GITHUB_API_BASE` | `https://api.github.com` | GitHub API base URL. |
| `CACHE_MAX_AGE_SECONDS` | `900` | How long a rendered SVG is fresh. Clamped to 30–86400. Lower = fresher, more API calls. |
| `CACHE_STALE_SECONDS` | `600` | `stale-while-revalidate` window. Clamped so `CACHE_MAX_AGE_SECONDS + CACHE_STALE_SECONDS` stays under 1 hour (3540s). |

The API keys are secrets, not vars: manage them with `wrangler secret put CAPY_API_KEY`
and optionally `wrangler secret put GITHUB_TOKEN` (or **Workers & Pages →
jtpotato-readme-worker → Settings → Variables and Secrets** in the Cloudflare
dashboard). A new Worker version also gets a fresh Workers Cache key, so layout
changes take effect on deploy; bump `USAGE_BACKUP_PATH` or `NEOFETCH_BACKUP_PATH`
in `src/index.ts` if you ever need to invalidate a fallback snapshot too.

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

The neofetch endpoint calls:

```text
GET https://api.github.com/users/jtpotato
GET https://api.github.com/users/jtpotato/repos?per_page=100&type=owner&sort=updated&page=1
GET https://api.github.com/search/commits?q=author%3Ajtpotato&per_page=1
POST https://api.github.com/graphql
GET https://avatars.githubusercontent.com/u/58995538?s=64
Authorization: Bearer <GITHUB_TOKEN>   # optional, but recommended
```

It sums `stargazers_count` across owned public repos for the stars line, picks the
most-starred repo and the most common `language`. The commits line comes from
`total_count` of the commit search. With `GITHUB_TOKEN`, a paginated GraphQL query
searches merged pull requests authored by the user, summing `additions` and
`deletions` for the `Lines` line.

GitHub does not expose total lines of code or total lines added/removed across all
commits. Some neofetch cards (for example `jeantimex/neofetch-profile`) estimate LOC
from repo counts; this Worker only shows real numbers: `Lines` counts
additions/deletions from merged PRs authored by the user, so commits pushed
directly without a PR are not included. Lines is omitted when no token is
configured; commits still render from the anonymous search API. The avatar
JPEG or PNG is decoded in the Worker, box-downsampled to 36×36 pixels, quantised,
and drawn as a crisp pixel mosaic. If the avatar cannot be loaded, a deterministic
identicon is drawn from the login instead so the stats still render.
