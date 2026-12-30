import { strict as assert } from "node:assert";
import { test } from "node:test";
import { renderErrorSvg, renderUsageSvg } from "../src/svg.ts";
import { usageWindow, type UsageSnapshot } from "../src/usage.ts";

function sampleSnapshot(): UsageSnapshot {
  const window = usageWindow(new Date("2026-12-30T05:00:00.000Z"));
  const inputs = [1200000, 2400000, 3600000, 9300000, 1800000, 4100000, 6200000];
  const outputs = [12000, 24000, 36000, 93000, 18000, 41000, 62000];
  return {
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    days: window.dates.map((date, index) => ({
      date,
      inputTokens: inputs[index]!,
      outputTokens: outputs[index]!,
      cacheReadTokens: Math.round(inputs[index]! * 0.8),
      cacheWriteTokens: 1000,
    })),
  };
}

test("renderUsageSvg renders a self-contained text-mode terminal graph", () => {
  const svg = renderUsageSvg(sampleSnapshot());

  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /role="img"/);
  assert.match(svg, /capy usage/);
  assert.match(svg, /last 7 days · UTC/);
  assert.match(svg, /total/);
  assert.match(svg, /Thu/);
  assert.match(svg, /Wed/);
  assert.match(svg, /[█▁▂▃▄▅▆▇]/);
  assert.match(svg, /[┌┐└┘│┤┼┬]/);
  assert.match(svg, /spark/);
  assert.doesNotMatch(svg, /<script/i);
  assert.doesNotMatch(svg, /href=/i);
  assert.doesNotMatch(svg, /<path|<polyline|<circle|<line/i);
});

test("renderUsageSvg handles zero usage without throwing", () => {
  const window = usageWindow(new Date("2026-12-30T05:00:00.000Z"));
  const svg = renderUsageSvg({
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    days: window.dates.map((date) => ({
      date,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })),
  });

  assert.match(svg, /total/);
  assert.match(svg, /1K/);
  assert.doesNotMatch(svg, /[█▁▂▃▄▅▆▇]/);
});

test("renderErrorSvg escapes untrusted text", () => {
  const svg = renderErrorSvg("bad <thing> & \"stuff\"", "detail <script>");
  assert.match(svg, /bad &lt;thing&gt; &amp; &quot;stuff&quot;/);
  assert.match(svg, /detail &lt;script&gt;/);
  assert.doesNotMatch(svg, /<script>/);
  assert.match(svg, /\[ERR\]/);
});
