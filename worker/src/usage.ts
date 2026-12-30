export const CAPY_API_DEFAULT_BASE = "https://api.capy.ai/api/v1";
export const USAGE_DAYS = 7;

const DAY_MS = 86_400_000;
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 250;

export interface DayUsage {
  date: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelUsage {
  model: string;
  label: string;
  tokens: number;
}

export interface UsageSnapshot {
  from: string;
  to: string;
  days: DayUsage[];
  models?: ModelUsage[];
}

export interface FetchUsageOptions {
  apiKey: string;
  baseUrl?: string;
  now?: Date;
  days?: number;
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
}

export class CapyApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "CapyApiError";
    this.status = status;
    this.code = code;
  }
}

interface ApiUsageRow {
  start?: unknown;
  tokens?: {
    inputTokens?: unknown;
    outputTokens?: unknown;
    cacheReadTokens?: unknown;
    cacheWriteTokens?: unknown;
  };
}

interface ApiUsagePage {
  items?: unknown;
  cursor?: unknown;
}

interface ApiModelUsageRow {
  dimensions?: {
    itemType?: unknown;
    itemId?: unknown;
    model?: unknown;
    label?: unknown;
  };
  tokens?: {
    inputTokens?: unknown;
    outputTokens?: unknown;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toTokenCount(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function usageWindow(now: Date, days = USAGE_DAYS): { from: Date; to: Date; dates: string[] } {
  const today = startOfUtcDay(now);
  const to = addUtcDays(today, 1);
  const from = addUtcDays(today, -(days - 1));
  const dates: string[] = [];
  for (let i = 0; i < days; i++) {
    dates.push(addUtcDays(from, i).toISOString().slice(0, 10));
  }
  return { from, to, dates };
}

async function fetchApiJson(url: URL, apiKey: string, fetchImpl: typeof fetch, retryDelayMs: number): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastError = error;
      if (attempt === 0) {
        await sleep(retryDelayMs);
        continue;
      }
      throw error;
    }

    if (response.ok) {
      return (await response.json()) as unknown;
    }

    let code: string | undefined;
    try {
      const body = (await response.json()) as { code?: unknown; error?: { code?: unknown } };
      const rawCode = body.error?.code ?? body.code;
      if (typeof rawCode === "string") code = rawCode;
    } catch {
      // The error body is optional; the status is enough.
    }

    const retryable = response.status === 429 || response.status === 503 || response.status >= 500;
    lastError = new CapyApiError(`Capy API returned ${response.status}`, response.status, code);
    if (!retryable || attempt > 0) throw lastError;
    await sleep(retryDelayMs);
  }
  throw lastError;
}

export async function fetchDailyUsage(options: FetchUsageOptions): Promise<UsageSnapshot> {
  const {
    apiKey,
    baseUrl = CAPY_API_DEFAULT_BASE,
    now = new Date(),
    days = USAGE_DAYS,
    fetchImpl = fetch,
    retryDelayMs = RETRY_DELAY_MS,
  } = options;

  if (!apiKey) {
    throw new Error("CAPY_API_KEY is not configured");
  }

  const window = usageWindow(now, days);
  const totals = new Map<string, DayUsage>();
  for (const date of window.dates) {
    totals.set(date, { date, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  }

  const endpoint = `${baseUrl.replace(/\/+$/, "")}/usage/series`;
  const seenCursors = new Set<string>();
  let cursor: string | null = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(endpoint);
    url.searchParams.set("from", window.from.toISOString());
    url.searchParams.set("to", window.to.toISOString());
    url.searchParams.set("granularity", "day");
    url.searchParams.set("limit", "1000");
    if (cursor) url.searchParams.set("cursor", cursor);

    const payload = (await fetchApiJson(url, apiKey, fetchImpl, retryDelayMs)) as ApiUsagePage;
    const items = Array.isArray(payload.items) ? payload.items : [];

    for (const raw of items) {
      const row = raw as ApiUsageRow;
      if (typeof row.start !== "string") continue;
      const parsed = new Date(row.start);
      if (Number.isNaN(parsed.getTime())) continue;
      const day = totals.get(parsed.toISOString().slice(0, 10));
      if (!day) continue;
      const tokens = row.tokens ?? {};
      day.inputTokens += toTokenCount(tokens.inputTokens);
      day.outputTokens += toTokenCount(tokens.outputTokens);
      day.cacheReadTokens += toTokenCount(tokens.cacheReadTokens);
      day.cacheWriteTokens += toTokenCount(tokens.cacheWriteTokens);
    }

    const nextCursor = typeof payload.cursor === "string" && payload.cursor.length > 0 ? payload.cursor : null;
    if (!nextCursor || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    days: window.dates.map((date) => totals.get(date)!),
  };
}

export async function fetchModelUsage(options: FetchUsageOptions): Promise<ModelUsage[]> {
  const {
    apiKey,
    baseUrl = CAPY_API_DEFAULT_BASE,
    now = new Date(),
    days = USAGE_DAYS,
    fetchImpl = fetch,
    retryDelayMs = RETRY_DELAY_MS,
  } = options;

  if (!apiKey) {
    throw new Error("CAPY_API_KEY is not configured");
  }

  const window = usageWindow(now, days);
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/usage/series`;
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  const byModel = new Map<string, ModelUsage>();

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(endpoint);
    url.searchParams.set("from", window.from.toISOString());
    url.searchParams.set("to", window.to.toISOString());
    url.searchParams.set("granularity", "day");
    url.searchParams.set("groupBy", "item");
    url.searchParams.set("limit", "1000");
    if (cursor) url.searchParams.set("cursor", cursor);

    const payload = (await fetchApiJson(url, apiKey, fetchImpl, retryDelayMs)) as ApiUsagePage;
    const items = Array.isArray(payload.items) ? payload.items : [];

    for (const raw of items) {
      const row = raw as ApiModelUsageRow;
      const dimensions = row.dimensions;
      if (!dimensions || dimensions.itemType !== "llm") continue;
      const model =
        typeof dimensions.model === "string" && dimensions.model.length > 0
          ? dimensions.model
          : typeof dimensions.itemId === "string"
            ? dimensions.itemId
            : undefined;
      if (!model) continue;
      const tokens = row.tokens ?? {};
      const total = toTokenCount(tokens.inputTokens) + toTokenCount(tokens.outputTokens);
      if (total <= 0) continue;
      const label = typeof dimensions.label === "string" && dimensions.label.length > 0 ? dimensions.label : model;
      const existing = byModel.get(model);
      if (existing) {
        existing.tokens += total;
      } else {
        byModel.set(model, { model, label, tokens: total });
      }
    }

    const nextCursor = typeof payload.cursor === "string" && payload.cursor.length > 0 ? payload.cursor : null;
    if (!nextCursor || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return [...byModel.values()].sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
}

function trimFixed(n: number, digits: number): string {
  return n
    .toFixed(digits)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*[1-9])0+$/, "$1");
}

const TOKEN_UNITS = ["", "K", "M", "B", "T"] as const;

export function formatTokens(value: number): string {
  const n = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (n === 0) return "0";
  if (n < 1000) {
    return n >= 10 ? String(Math.round(n)) : trimFixed(n, 2);
  }
  let scaled = n;
  let unitIndex = 0;
  while (scaled >= 1000 && unitIndex < TOKEN_UNITS.length - 1) {
    scaled /= 1000;
    unitIndex++;
  }
  if (Number(scaled.toFixed(1)) >= 1000 && unitIndex < TOKEN_UNITS.length - 1) {
    scaled /= 1000;
    unitIndex++;
  }
  return `${trimFixed(scaled, 1)}${TOKEN_UNITS[unitIndex]}`;
}

export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1000;
  const exponent = Math.floor(Math.log10(value));
  const magnitude = Math.pow(10, exponent);
  const fraction = value / magnitude;
  const step = [1, 2, 2.5, 5, 10].find((candidate) => fraction <= candidate) ?? 10;
  return step * magnitude;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function weekdayShort(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  return WEEKDAYS[date.getUTCDay()] ?? "???";
}

export function dateShort(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  return `${WEEKDAYS[date.getUTCDay()] ?? "???"} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] ?? ""}`;
}
