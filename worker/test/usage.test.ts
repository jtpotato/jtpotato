import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  CapyApiError,
  fetchDailyUsage,
  fetchModelUsage,
  formatTokens,
  niceMax,
  usageWindow,
  weekdayShort,
  dateShort,
} from "../src/usage.ts";

test("usageWindow returns seven UTC day buckets ending today", () => {
  const window = usageWindow(new Date("2026-12-30T05:00:00.000Z"));
  assert.equal(window.from.toISOString(), "2026-12-24T00:00:00.000Z");
  assert.equal(window.to.toISOString(), "2026-12-31T00:00:00.000Z");
  assert.deepEqual(window.dates, [
    "2026-12-24",
    "2026-12-25",
    "2026-12-26",
    "2026-12-27",
    "2026-12-28",
    "2026-12-29",
    "2026-12-30",
  ]);
});

test("fetchDailyUsage requests the official series endpoint and follows cursors", async () => {
  const calls: { url: URL; authorization: string | null }[] = [];
  const pages = [
    {
      items: [
        {
          start: "2026-12-24T00:00:00.000Z",
          tokens: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 50 },
        },
        {
          start: "2026-12-25T00:00:00.000Z",
          tokens: { inputTokens: 2000, outputTokens: 200, cacheReadTokens: 1500, cacheWriteTokens: 0 },
        },
      ],
      cursor: "1:page-two",
    },
    {
      items: [
        {
          start: "2026-12-24T00:00:00.000Z",
          tokens: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 400, cacheWriteTokens: 0 },
        },
        {
          start: "2026-12-30T00:00:00.000Z",
          tokens: { inputTokens: 3000, outputTokens: 300, cacheReadTokens: 2000, cacheWriteTokens: 0 },
        },
      ],
      cursor: null,
    },
  ];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    calls.push({
      url,
      authorization: new Headers(init?.headers).get("Authorization"),
    });
    const page = pages[calls.length - 1];
    return new Response(JSON.stringify(page), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const snapshot = await fetchDailyUsage({
    apiKey: "capy_test_key",
    now: new Date("2026-12-30T05:00:00.000Z"),
    fetchImpl: fakeFetch,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.url.origin + calls[0]!.url.pathname, "https://api.capy.ai/api/v1/usage/series");
  assert.equal(calls[0]!.authorization, "Bearer capy_test_key");
  assert.equal(calls[0]!.url.searchParams.get("from"), "2026-12-24T00:00:00.000Z");
  assert.equal(calls[0]!.url.searchParams.get("to"), "2026-12-31T00:00:00.000Z");
  assert.equal(calls[0]!.url.searchParams.get("granularity"), "day");
  assert.equal(calls[0]!.url.searchParams.get("limit"), "1000");
  assert.equal(calls[0]!.url.searchParams.get("cursor"), null);
  assert.equal(calls[1]!.url.searchParams.get("cursor"), "1:page-two");

  assert.equal(snapshot.days.length, 7);
  assert.deepEqual(snapshot.days[0], {
    date: "2026-12-24",
    inputTokens: 1500,
    outputTokens: 150,
    cacheReadTokens: 1200,
    cacheWriteTokens: 50,
  });
  assert.deepEqual(snapshot.days[1], {
    date: "2026-12-25",
    inputTokens: 2000,
    outputTokens: 200,
    cacheReadTokens: 1500,
    cacheWriteTokens: 0,
  });
  assert.deepEqual(snapshot.days[2], {
    date: "2026-12-26",
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  assert.deepEqual(snapshot.days[6], {
    date: "2026-12-30",
    inputTokens: 3000,
    outputTokens: 300,
    cacheReadTokens: 2000,
    cacheWriteTokens: 0,
  });
});

test("fetchModelUsage groups usage by item and sums tokens per model", async () => {
  const calls: { url: URL; authorization: string | null }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    calls.push({ url, authorization: new Headers(init?.headers).get("Authorization") });
    return new Response(
      JSON.stringify({
        items: [
          {
            start: "2026-12-24T00:00:00.000Z",
            dimensions: { itemType: "llm", itemId: "model-b", model: "model-b", label: "Model B" },
            tokens: { inputTokens: 2000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
          },
          {
            start: "2026-12-25T00:00:00.000Z",
            dimensions: { itemType: "llm", itemId: "model-a", model: "model-a", label: "Model A" },
            tokens: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
          },
          {
            start: "2026-12-25T00:00:00.000Z",
            dimensions: { itemType: "llm", itemId: "model-a", model: "model-a", label: "Model A" },
            tokens: { inputTokens: 500, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          },
          {
            start: "2026-12-25T00:00:00.000Z",
            dimensions: { itemType: "machine", itemId: "large", model: null, label: "Large" },
            tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          },
          {
            start: "2026-12-25T00:00:00.000Z",
            dimensions: { itemType: "llm", itemId: "model-zero", model: "model-zero", label: "Zero" },
            tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          },
        ],
        cursor: null,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const models = await fetchModelUsage({
    apiKey: "capy_test_key",
    now: new Date("2026-12-30T05:00:00.000Z"),
    fetchImpl: fakeFetch,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url.origin + calls[0]!.url.pathname, "https://api.capy.ai/api/v1/usage/series");
  assert.equal(calls[0]!.authorization, "Bearer capy_test_key");
  assert.equal(calls[0]!.url.searchParams.get("from"), "2026-12-24T00:00:00.000Z");
  assert.equal(calls[0]!.url.searchParams.get("to"), "2026-12-31T00:00:00.000Z");
  assert.equal(calls[0]!.url.searchParams.get("granularity"), "day");
  assert.equal(calls[0]!.url.searchParams.get("groupBy"), "item");
  assert.deepEqual(models, [
    { model: "model-b", label: "Model B", tokens: 2100 },
    { model: "model-a", label: "Model A", tokens: 1550 },
  ]);
});

test("fetchDailyUsage retries a transient 503 once", async () => {
  let attempts = 0;
  const fakeFetch: typeof fetch = async () => {
    attempts++;
    if (attempts === 1) {
      return new Response(JSON.stringify({ error: { code: "capy/UsageUnavailable" } }), { status: 503 });
    }
    return new Response(JSON.stringify({ items: [], cursor: null }), { status: 200 });
  };

  const snapshot = await fetchDailyUsage({
    apiKey: "capy_test_key",
    now: new Date("2026-12-30T05:00:00.000Z"),
    fetchImpl: fakeFetch,
    retryDelayMs: 0,
  });

  assert.equal(attempts, 2);
  assert.equal(snapshot.days.length, 7);
  assert.equal(snapshot.days.every((day) => day.inputTokens === 0), true);
});

test("fetchDailyUsage surfaces Capy API errors without retrying 401", async () => {
  let attempts = 0;
  const fakeFetch: typeof fetch = async () => {
    attempts++;
    return new Response(JSON.stringify({ error: { code: "capy/Unauthorized" } }), { status: 401 });
  };

  await assert.rejects(
    () =>
      fetchDailyUsage({
        apiKey: "bad_key",
        now: new Date("2026-12-30T05:00:00.000Z"),
        fetchImpl: fakeFetch,
        retryDelayMs: 0,
      }),
    (error: unknown) => {
      assert.ok(error instanceof CapyApiError);
      assert.equal(error.status, 401);
      assert.equal(error.code, "capy/Unauthorized");
      return true;
    },
  );
  assert.equal(attempts, 1);
});

test("formatTokens produces compact fixed-width friendly labels", () => {
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(7), "7");
  assert.equal(formatTokens(2.5), "2.5");
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(1000), "1K");
  assert.equal(formatTokens(12400), "12.4K");
  assert.equal(formatTokens(999999), "1M");
  assert.equal(formatTokens(1240000), "1.2M");
  assert.equal(formatTokens(12400000), "12.4M");
  assert.equal(formatTokens(999900000), "999.9M");
  assert.equal(formatTokens(999960000), "1B");
  assert.equal(formatTokens(1500000000), "1.5B");
  assert.equal(formatTokens(Number.NaN), "0");
});

test("niceMax rounds token counts up to a readable axis maximum", () => {
  assert.equal(niceMax(0), 1000);
  assert.equal(niceMax(9300000), 10000000);
  assert.equal(niceMax(2400000), 2500000);
  assert.equal(niceMax(200), 200);
  assert.equal(niceMax(1), 1);
});

test("date helpers use UTC dates", () => {
  assert.equal(weekdayShort("2026-12-24"), "Thu");
  assert.equal(weekdayShort("2026-12-30"), "Wed");
  assert.equal(dateShort("2026-12-29"), "Tue 29 Dec");
});
