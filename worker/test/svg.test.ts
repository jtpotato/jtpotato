import { strict as assert } from "node:assert";
import { test } from "node:test";
import { SVG_WIDTH, renderErrorSvg, renderUsageSvg } from "../src/svg.ts";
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
    models: [
      { model: "model-a", label: "Model A", tokens: 6_000_000 },
      { model: "model-b", label: "Model B", tokens: 3_000_000 },
      { model: "model-c", label: "Model C", tokens: 1_000_000 },
    ],
  };
}

test("renderUsageSvg renders a self-contained text-mode terminal graph", () => {
  const svg = renderUsageSvg(sampleSnapshot());

  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, new RegExp(`<svg[^>]*width="${SVG_WIDTH}"`));
  assert.match(svg, /role="img"/);
  assert.match(svg, /capy usage/);
  assert.match(svg, /last 7 days · UTC/);
  assert.match(svg, /total/);
  assert.match(svg, /Thu/);
  assert.match(svg, /Wed/);
  assert.match(svg, /[█▁▂▃▄▅▆▇]/);
  assert.match(svg, /[┌┐└┘│┤┼┬]/);
  assert.match(svg, /spark/);
  assert.match(svg, /<polygon /);
  assert.match(svg, /Model A · 60%/);
  assert.doesNotMatch(svg, /<script/i);
  assert.doesNotMatch(svg, /href=/i);
  assert.doesNotMatch(svg, /<path|<polyline|<circle|<line/i);
});

test("renderUsageSvg shows when the image was updated in UTC", () => {
  const svg = renderUsageSvg(sampleSnapshot(), { updatedAt: new Date("2026-12-30T02:05:00.000Z") });
  assert.match(svg, /last 7 days · updated 30 Dec 2026 02:05 UTC/);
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
  assert.doesNotMatch(svg, /<polygon /);
});

test("renderUsageSvg sizes model treemap polygons by token share", () => {
  const window = usageWindow(new Date("2026-12-30T05:00:00.000Z"));
  const svg = renderUsageSvg({
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    days: window.dates.map((date) => ({
      date,
      inputTokens: 1000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })),
    models: [
      { model: "model-a", label: "Model A", tokens: 6000 },
      { model: "model-b", label: "Model B", tokens: 3000 },
      { model: "model-c", label: "Model C", tokens: 1000 },
    ],
  });

  const polygons = [...svg.matchAll(/<polygon points="([^"]+)" fill="([^"]+)"/g)];
  assert.equal(polygons.length, 3);

  const areas = polygons.map((match) => {
    const points = match[1]!.trim().split(/\s+/).map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { x: x!, y: y! };
    });
    let twiceArea = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      const q = points[(i + 1) % points.length]!;
      twiceArea += p.x * q.y - q.x * p.y;
    }
    return Math.abs(twiceArea) / 2;
  });

  const totalArea = areas.reduce((sum, area) => sum + area, 0);
  assert.ok(Math.abs(areas[0]! / totalArea - 0.6) < 0.01);
  assert.ok(Math.abs(areas[1]! / totalArea - 0.3) < 0.01);
  assert.ok(Math.abs(areas[2]! / totalArea - 0.1) < 0.01);
  assert.match(svg, /Model A/);
  assert.match(svg, /Model B/);
  assert.match(svg, /Model C/);
});

test("renderUsageSvg adds a legend for model polygons too small for labels", () => {
  const window = usageWindow(new Date("2026-12-30T05:00:00.000Z"));
  const svg = renderUsageSvg({
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    days: window.dates.map((date) => ({
      date,
      inputTokens: 1000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })),
    models: [
      { model: "model-a", label: "Model A", tokens: 1_000_000 },
      { model: "model-tiny", label: "Model Tiny", tokens: 1 },
    ],
  });

  assert.equal([...svg.matchAll(/<polygon /g)].length, 2);
  assert.match(svg, /Model Tiny &lt;0\.1%/);
});

test("renderErrorSvg escapes untrusted text", () => {
  const svg = renderErrorSvg("bad <thing> & \"stuff\"", "detail <script>");
  assert.match(svg, /bad &lt;thing&gt; &amp; &quot;stuff&quot;/);
  assert.match(svg, /detail &lt;script&gt;/);
  assert.doesNotMatch(svg, /<script>/);
  assert.match(svg, /\[ERR\]/);
});
