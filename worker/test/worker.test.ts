import { strict as assert } from "node:assert";
import { test } from "node:test";
import { handleRequest, type Env } from "../src/index.ts";

class FakeCache {
  store = new Map<string, Response>();

  async match(request: Request | string): Promise<Response | undefined> {
    const key = typeof request === "string" ? request : request.url;
    return this.store.get(key)?.clone();
  }

  async put(request: Request | string, response: Response): Promise<void> {
    const key = typeof request === "string" ? request : request.url;
    this.store.set(key, response.clone());
  }

  async delete(request: Request | string): Promise<boolean> {
    const key = typeof request === "string" ? request : request.url;
    return this.store.delete(key);
  }
}

function fakeContext() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(promise);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    async settle() {
      await Promise.all(pending);
    },
  };
}

function usageFetch(now = new Date("2026-12-30T05:00:00.000Z")): typeof fetch {
  const day = now.toISOString().slice(0, 10);
  return async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const body =
      url.searchParams.get("groupBy") === "item"
        ? {
            items: [
              {
                start: `${day}T00:00:00.000Z`,
                dimensions: {
                  itemType: "llm",
                  itemId: "anthropic/claude-opus",
                  model: "anthropic/claude-opus",
                  label: "Claude Opus",
                },
                tokens: { inputTokens: 1200000, outputTokens: 50000, cacheReadTokens: 0, cacheWriteTokens: 0 },
              },
              {
                start: `${day}T00:00:00.000Z`,
                dimensions: { itemType: "llm", itemId: "openai/gpt", model: "openai/gpt", label: "GPT" },
                tokens: { inputTokens: 300000, outputTokens: 25000, cacheReadTokens: 0, cacheWriteTokens: 0 },
              },
            ],
            cursor: null,
          }
        : {
            items: [
              {
                start: `${day}T00:00:00.000Z`,
                tokens: { inputTokens: 1500000, outputTokens: 25000, cacheReadTokens: 1000000, cacheWriteTokens: 0 },
              },
            ],
            cursor: null,
          };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
}

const env: Env = {
  CAPY_API_KEY: "capy_test_key",
  CAPY_API_BASE: "https://api.capy.ai/api/v1",
  CACHE_MAX_AGE_SECONDS: "900",
  CACHE_STALE_SECONDS: "86400",
};

test("serves a cached SVG response from the official usage API", async () => {
  const cache = new FakeCache();
  const { ctx, settle } = fakeContext();
  const now = new Date("2026-12-30T05:00:00.000Z");

  const response = await handleRequest(
    new Request("https://usage.example/usage.svg"),
    env,
    ctx,
    { cache: cache as unknown as Cache, fetchImpl: usageFetch(now), now: () => now },
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/svg+xml; charset=utf-8");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=900, stale-while-revalidate=86400");
  assert.equal(response.headers.get("X-Usage-Generated-At"), now.toISOString());
  assert.equal(response.headers.get("ETag"), `W/"capy-usage-${now.getTime()}"`);

  const body = await response.text();
  assert.match(body, /^<svg /);
  assert.match(body, /1\.5M/);
  assert.match(body, /Wed/);
  assert.equal([...body.matchAll(/<polygon /g)].length, 2);

  await settle();
  assert.equal(cache.store.size, 1);
});

test("HEAD returns headers without a body and ETag revalidation returns 304", async () => {
  const cache = new FakeCache();
  const now = new Date("2026-12-30T05:00:00.000Z");

  const headCtx = fakeContext();
  const head = await handleRequest(new Request("https://usage.example/", { method: "HEAD" }), env, headCtx.ctx, {
    cache: cache as unknown as Cache,
    fetchImpl: usageFetch(now),
    now: () => now,
  });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const conditionalCtx = fakeContext();
  const notModified = await handleRequest(
    new Request("https://usage.example/", {
      headers: { "If-None-Match": `W/"capy-usage-${now.getTime()}"` },
    }),
    env,
    conditionalCtx.ctx,
    { cache: cache as unknown as Cache, fetchImpl: usageFetch(now), now: () => now },
  );
  assert.equal(notModified.status, 304);
  assert.equal(await notModified.text(), "");
});

test("serves the last good snapshot when the Capy API fails", async () => {
  const cache = new FakeCache();
  const now = new Date("2026-12-30T05:00:00.000Z");
  const first = fakeContext();
  await handleRequest(new Request("https://usage.example/"), env, first.ctx, {
    cache: cache as unknown as Cache,
    fetchImpl: usageFetch(now),
    now: () => now,
  });
  await first.settle();

  const failingFetch: typeof fetch = async () => new Response("down", { status: 503 });
  const second = fakeContext();
  const response = await handleRequest(new Request("https://usage.example/"), env, second.ctx, {
    cache: cache as unknown as Cache,
    fetchImpl: failingFetch,
    now: () => new Date("2026-12-30T06:00:00.000Z"),
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Usage-Stale"), "1");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=60, stale-while-revalidate=300");
  assert.match(await response.text(), /^<svg /);
});

test("returns a briefly cached error SVG when the Capy API fails and no snapshot is cached", async () => {
  const cache = new FakeCache();
  const { ctx } = fakeContext();
  const failingFetch: typeof fetch = async () => new Response("down", { status: 503 });

  const response = await handleRequest(new Request("https://usage.example/"), env, ctx, {
    cache: cache as unknown as Cache,
    fetchImpl: failingFetch,
    now: () => new Date("2026-12-30T05:00:00.000Z"),
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Usage-Error"), "1");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=30, stale-while-revalidate=300");
  const body = await response.text();
  assert.match(body, /\[ERR\]/);
  assert.match(body, /Capy API returned 503/);
});

test("missing API key and unsupported requests return clear responses", async () => {
  const cache = new FakeCache();
  const { ctx } = fakeContext();

  const missingKey = await handleRequest(
    new Request("https://usage.example/"),
    { CAPY_API_BASE: "https://api.capy.ai/api/v1" },
    ctx,
    { cache: cache as unknown as Cache, fetchImpl: usageFetch(), now: () => new Date("2026-12-30T05:00:00.000Z") },
  );
  assert.equal(missingKey.status, 500);
  assert.equal(missingKey.headers.get("Cache-Control"), "no-store");
  assert.match(await missingKey.text(), /CAPY_API_KEY is not configured/);

  const methodNotAllowed = await handleRequest(new Request("https://usage.example/", { method: "POST" }), env, ctx, {
    cache: cache as unknown as Cache,
  });
  assert.equal(methodNotAllowed.status, 405);
  assert.equal(methodNotAllowed.headers.get("Allow"), "GET, HEAD");

  const notFound = await handleRequest(new Request("https://usage.example/nope"), env, ctx, {
    cache: cache as unknown as Cache,
  });
  assert.equal(notFound.status, 404);
});
