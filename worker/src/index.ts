import { CAPY_API_DEFAULT_BASE, CapyApiError, fetchDailyUsage, fetchModelUsage } from "./usage.ts";
import { GitHubApiError, fetchGitHubSnapshot } from "./github.ts";
import { renderErrorSvg, renderUsageSvg } from "./svg.ts";
import { renderNeofetchSvg } from "./neofetch.ts";

export interface Env {
  CAPY_API_KEY?: string;
  CAPY_API_BASE?: string;
  CACHE_MAX_AGE_SECONDS?: string;
  CACHE_STALE_SECONDS?: string;
  GITHUB_USER?: string;
  GITHUB_TOKEN?: string;
  GITHUB_API_BASE?: string;
}

export interface HandlerDeps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  cache?: Cache;
}

type EndpointKind = "usage" | "neofetch";

interface SvgResult {
  svg: string;
  generatedAt: number;
}

interface SvgResponseOptions {
  kind?: EndpointKind;
  status: number;
  cacheControl: string;
  generatedAt?: number | string;
  etag?: string;
  stale?: boolean;
  error?: boolean;
}

const SVG_CONTENT_TYPE = "image/svg+xml; charset=utf-8";
const DEFAULT_MAX_AGE_SECONDS = 900;
const DEFAULT_STALE_SECONDS = 600;
const MAX_CACHE_TOTAL_SECONDS = 3540;
const BACKUP_TTL_SECONDS = 86_400;
const STALE_FALLBACK_MAX_AGE_SECONDS = 60;
const STALE_FALLBACK_WINDOW_SECONDS = 300;
const ERROR_CACHE_MAX_AGE_SECONDS = 30;
const ERROR_CACHE_WINDOW_SECONDS = 300;
const USAGE_BACKUP_PATH = "/__capy-usage/last-good-v1";
const NEOFETCH_BACKUP_PATH = "/__capy-neofetch/last-good-v1";

let usageInflight: Promise<SvgResult> | null = null;
let neofetchInflight: Promise<SvgResult> | null = null;

function parseSeconds(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function headerPrefix(kind: EndpointKind): string {
  return kind === "neofetch" ? "X-Neofetch" : "X-Usage";
}

function backupKey(url: URL, path: string): Request {
  return new Request(new URL(path, url.origin).toString(), { method: "GET" });
}

async function readBackup(cache: Cache | undefined, url: URL, path: string): Promise<Response | null> {
  if (!cache) return null;
  try {
    return (await cache.match(backupKey(url, path))) ?? null;
  } catch {
    return null;
  }
}

async function writeBackup(
  cache: Cache | undefined,
  url: URL,
  path: string,
  svg: string,
  generatedAt: number,
  ttlSeconds: number,
  kind: EndpointKind,
): Promise<void> {
  if (!cache) return;
  try {
    await cache.put(
      backupKey(url, path),
      new Response(svg, {
        status: 200,
        headers: {
          "Content-Type": SVG_CONTENT_TYPE,
          "Cache-Control": `public, max-age=${ttlSeconds}`,
          [`${headerPrefix(kind)}-Generated-At`]: new Date(generatedAt).toISOString(),
        },
      }),
    );
  } catch {
    // Backup caching is best-effort; cache failures must not break the response.
  }
}

async function loadUsage(apiKey: string, apiBase: string, now: Date, fetchImpl: typeof fetch): Promise<SvgResult> {
  if (usageInflight) return usageInflight;
  let run: Promise<SvgResult>;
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
    return { svg: renderUsageSvg({ ...snapshot, models }, { updatedAt: now }), generatedAt: now.getTime() };
  })().finally(() => {
    if (usageInflight === run) usageInflight = null;
  });
  usageInflight = run;
  return run;
}

async function loadNeofetch(env: Env, now: Date, fetchImpl: typeof fetch): Promise<SvgResult> {
  if (neofetchInflight) return neofetchInflight;
  let run: Promise<SvgResult>;
  run = (async () => {
    const snapshot = await fetchGitHubSnapshot({
      user: env.GITHUB_USER,
      token: env.GITHUB_TOKEN,
      apiBase: env.GITHUB_API_BASE,
      fetchImpl,
    });
    return { svg: renderNeofetchSvg(snapshot), generatedAt: now.getTime() };
  })().finally(() => {
    if (neofetchInflight === run) neofetchInflight = null;
  });
  neofetchInflight = run;
  return run;
}

function buildSvgResponse(request: Request, svg: string, options: SvgResponseOptions): Response {
  const kind = options.kind ?? "usage";
  const prefix = headerPrefix(kind);
  const headers = new Headers({
    "Content-Type": SVG_CONTENT_TYPE,
    "Cache-Control": options.cacheControl,
    "X-Content-Type-Options": "nosniff",
  });

  if (options.generatedAt !== undefined) {
    const iso =
      typeof options.generatedAt === "number" ? new Date(options.generatedAt).toISOString() : options.generatedAt;
    headers.set(`${prefix}-Generated-At`, iso);
  }
  if (options.stale) headers.set(`${prefix}-Stale`, "1");
  if (options.error) headers.set(`${prefix}-Error`, "1");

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

async function serveCachedSvg(
  kind: EndpointKind,
  request: Request,
  url: URL,
  cache: Cache,
  ctx: ExecutionContext,
  load: () => Promise<SvgResult>,
  backupPath: string,
  maxAge: number,
  staleWindow: number,
  errorMessage: string,
  errorDetail: (error: unknown) => string,
): Promise<Response> {
  const prefix = headerPrefix(kind);
  try {
    const result = await load();
    ctx.waitUntil(writeBackup(cache, url, backupPath, result.svg, result.generatedAt, BACKUP_TTL_SECONDS, kind));
    return buildSvgResponse(request, result.svg, {
      kind,
      status: 200,
      cacheControl: `public, max-age=${maxAge}, stale-while-revalidate=${staleWindow}`,
      generatedAt: result.generatedAt,
      etag: `W/"capy-${kind}-${result.generatedAt}"`,
    });
  } catch (error) {
    console.error(`capy-worker: failed to refresh ${kind}:`, error instanceof Error ? error.message : String(error));
    const backup = await readBackup(cache, url, backupPath);
    if (backup) {
      const svg = await backup.text();
      return buildSvgResponse(request, svg, {
        kind,
        status: 200,
        cacheControl: `public, max-age=${STALE_FALLBACK_MAX_AGE_SECONDS}, stale-while-revalidate=${STALE_FALLBACK_WINDOW_SECONDS}`,
        generatedAt: backup.headers.get(`${prefix}-Generated-At`) ?? undefined,
        stale: true,
      });
    }
    const errorOptions =
      kind === "neofetch"
        ? { frameTitle: "neofetch", titlePrefix: "GitHub neofetch error" }
        : { frameTitle: "error", titlePrefix: "Capy usage error" };
    return buildSvgResponse(request, renderErrorSvg(errorMessage, errorDetail(error), errorOptions), {
      kind,
      status: 200,
      cacheControl: `public, max-age=${ERROR_CACHE_MAX_AGE_SECONDS}, stale-while-revalidate=${ERROR_CACHE_WINDOW_SECONDS}`,
      error: true,
    });
  }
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

  const isUsagePath = url.pathname === "/" || url.pathname === "/usage" || url.pathname === "/usage.svg";
  const isNeofetchPath = url.pathname === "/neofetch" || url.pathname === "/neofetch.svg";
  if (!isUsagePath && !isNeofetchPath) {
    return new Response("Not Found\n", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const maxAge = parseSeconds(env.CACHE_MAX_AGE_SECONDS, DEFAULT_MAX_AGE_SECONDS, 30, 1800);
  const staleWindow = Math.min(
    parseSeconds(env.CACHE_STALE_SECONDS, DEFAULT_STALE_SECONDS, 60, MAX_CACHE_TOTAL_SECONDS),
    MAX_CACHE_TOTAL_SECONDS - maxAge,
  );
  const cache = deps.cache ?? caches.default;
  const now = deps.now?.() ?? new Date();
  const fetchImpl = deps.fetchImpl ?? fetch;

  if (isNeofetchPath) {
    return serveCachedSvg(
      "neofetch",
      request,
      url,
      cache,
      ctx,
      () => loadNeofetch(env, now, fetchImpl),
      NEOFETCH_BACKUP_PATH,
      maxAge,
      staleWindow,
      "github profile is temporarily unavailable",
      (error) =>
        error instanceof GitHubApiError
          ? `GitHub API returned ${error.status}`
          : "No cached snapshot is available yet",
    );
  }

  if (!env.CAPY_API_KEY) {
    return buildSvgResponse(
      request,
      renderErrorSvg("CAPY_API_KEY is not configured", "Run: wrangler secret put CAPY_API_KEY"),
      { status: 500, cacheControl: "no-store" },
    );
  }

  const apiBase = env.CAPY_API_BASE || CAPY_API_DEFAULT_BASE;
  return serveCachedSvg(
    "usage",
    request,
    url,
    cache,
    ctx,
    () => loadUsage(env.CAPY_API_KEY!, apiBase, now, fetchImpl),
    USAGE_BACKUP_PATH,
    maxAge,
    staleWindow,
    "usage is temporarily unavailable",
    (error) =>
      error instanceof CapyApiError
        ? `Capy API returned ${error.status}`
        : "No cached snapshot is available yet",
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
