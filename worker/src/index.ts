import { CAPY_API_DEFAULT_BASE, CapyApiError, fetchDailyUsage, fetchModelUsage } from "./usage.ts";
import { renderErrorSvg, renderUsageSvg } from "./svg.ts";

export interface Env {
  CAPY_API_KEY?: string;
  CAPY_API_BASE?: string;
  CACHE_MAX_AGE_SECONDS?: string;
  CACHE_STALE_SECONDS?: string;
}

export interface HandlerDeps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  cache?: Cache;
}

interface UsageResult {
  svg: string;
  generatedAt: number;
}

interface SvgResponseOptions {
  status: number;
  cacheControl: string;
  generatedAt?: number | string;
  etag?: string;
  stale?: boolean;
  error?: boolean;
}

const SVG_CONTENT_TYPE = "image/svg+xml; charset=utf-8";
const DEFAULT_MAX_AGE_SECONDS = 900;
const DEFAULT_STALE_SECONDS = 86_400;
const STALE_FALLBACK_MAX_AGE_SECONDS = 60;
const STALE_FALLBACK_WINDOW_SECONDS = 300;
const ERROR_CACHE_MAX_AGE_SECONDS = 30;
const ERROR_CACHE_WINDOW_SECONDS = 300;
const BACKUP_CACHE_PATH = "/__capy-usage/last-good-v1";

let inflight: Promise<UsageResult> | null = null;

function parseSeconds(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function backupKey(url: URL): Request {
  return new Request(new URL(BACKUP_CACHE_PATH, url.origin).toString(), { method: "GET" });
}

async function readBackup(cache: Cache | undefined, url: URL): Promise<Response | null> {
  if (!cache) return null;
  try {
    return (await cache.match(backupKey(url))) ?? null;
  } catch {
    return null;
  }
}

async function writeBackup(cache: Cache | undefined, url: URL, svg: string, generatedAt: number, ttlSeconds: number): Promise<void> {
  if (!cache) return;
  try {
    await cache.put(
      backupKey(url),
      new Response(svg, {
        status: 200,
        headers: {
          "Content-Type": SVG_CONTENT_TYPE,
          "Cache-Control": `public, max-age=${ttlSeconds}`,
          "X-Usage-Generated-At": new Date(generatedAt).toISOString(),
        },
      }),
    );
  } catch {
    // Backup caching is best-effort; cache failures must not break the response.
  }
}

async function loadUsage(apiKey: string, apiBase: string, now: Date, fetchImpl: typeof fetch): Promise<UsageResult> {
  if (inflight) return inflight;
  let run: Promise<UsageResult>;
  run = (async () => {
    const [snapshot, models] = await Promise.all([
      fetchDailyUsage({ apiKey, baseUrl: apiBase, now, fetchImpl }),
      fetchModelUsage({ apiKey, baseUrl: apiBase, now, fetchImpl }).catch((error) => {
        console.error(
          "capy-usage: failed to refresh model usage:",
          error instanceof Error ? error.message : String(error),
        );
        return [];
      }),
    ]);
    return { svg: renderUsageSvg({ ...snapshot, models }), generatedAt: now.getTime() };
  })().finally(() => {
    if (inflight === run) inflight = null;
  });
  inflight = run;
  return run;
}

function buildSvgResponse(request: Request, svg: string, options: SvgResponseOptions): Response {
  const headers = new Headers({
    "Content-Type": SVG_CONTENT_TYPE,
    "Cache-Control": options.cacheControl,
    "X-Content-Type-Options": "nosniff",
  });

  if (options.generatedAt !== undefined) {
    const iso =
      typeof options.generatedAt === "number" ? new Date(options.generatedAt).toISOString() : options.generatedAt;
    headers.set("X-Usage-Generated-At", iso);
  }
  if (options.stale) headers.set("X-Usage-Stale", "1");
  if (options.error) headers.set("X-Usage-Error", "1");

  if (options.etag) {
    headers.set("ETag", options.etag);
    const ifNoneMatch = request.headers.get("If-None-Match");
    const matched =
      options.status === 200 &&
      (ifNoneMatch === "*" ||
        (ifNoneMatch !== null &&
          ifNoneMatch.split(",").some((candidate) => candidate.trim() === options.etag)));
    if (matched) {
      return new Response(null, { status: 304, headers });
    }
  }

  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: options.status, headers });
  }
  return new Response(svg, { status: options.status, headers });
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  deps: HandlerDeps = {},
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed\n", {
      status: 405,
      headers: { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  if (url.pathname !== "/" && url.pathname !== "/usage" && url.pathname !== "/usage.svg") {
    return new Response("Not Found\n", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  if (!env.CAPY_API_KEY) {
    return buildSvgResponse(
      request,
      renderErrorSvg("CAPY_API_KEY is not configured", "Run: wrangler secret put CAPY_API_KEY"),
      { status: 500, cacheControl: "no-store" },
    );
  }

  const maxAge = parseSeconds(env.CACHE_MAX_AGE_SECONDS, DEFAULT_MAX_AGE_SECONDS, 30, 86_400);
  const staleWindow = Math.max(maxAge, parseSeconds(env.CACHE_STALE_SECONDS, DEFAULT_STALE_SECONDS, 60, 604_800));
  const cache = deps.cache ?? caches.default;
  const now = deps.now?.() ?? new Date();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const apiBase = env.CAPY_API_BASE || CAPY_API_DEFAULT_BASE;

  try {
    const result = await loadUsage(env.CAPY_API_KEY, apiBase, now, fetchImpl);
    ctx.waitUntil(writeBackup(cache, url, result.svg, result.generatedAt, staleWindow));
    return buildSvgResponse(request, result.svg, {
      status: 200,
      cacheControl: `public, max-age=${maxAge}, stale-while-revalidate=${staleWindow}`,
      generatedAt: result.generatedAt,
      etag: `W/"capy-usage-${result.generatedAt}"`,
    });
  } catch (error) {
    console.error("capy-usage: failed to refresh usage:", error instanceof Error ? error.message : String(error));
    const backup = await readBackup(cache, url);
    if (backup) {
      const svg = await backup.text();
      return buildSvgResponse(request, svg, {
        status: 200,
        cacheControl: `public, max-age=${STALE_FALLBACK_MAX_AGE_SECONDS}, stale-while-revalidate=${STALE_FALLBACK_WINDOW_SECONDS}`,
        generatedAt: backup.headers.get("X-Usage-Generated-At") ?? undefined,
        stale: true,
      });
    }
    const detail =
      error instanceof CapyApiError
        ? `Capy API returned ${error.status}`
        : "No cached snapshot is available yet";
    return buildSvgResponse(request, renderErrorSvg("usage is temporarily unavailable", detail), {
      status: 200,
      cacheControl: `public, max-age=${ERROR_CACHE_MAX_AGE_SECONDS}, stale-while-revalidate=${ERROR_CACHE_WINDOW_SECONDS}`,
      error: true,
    });
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
