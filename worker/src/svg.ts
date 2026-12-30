import { polygonCentroid, voronoiTreemap, type TreemapPoint } from "./treemap.ts";
import { dateShort, formatTokens, niceMax, weekdayShort, type DayUsage, type UsageSnapshot } from "./usage.ts";

export const COLS = 120;
const CHART_ROW_START = 2;
const CHART_ROWS = 12;
const ROWS = 21;
const DAY_SLOTS = 7;
const BAR_WIDTH = 11;
const SLOT_WIDTH = 15;
const BAR_CENTER_OFFSET = Math.floor(BAR_WIDTH / 2);
const LABEL_OFFSET = Math.floor((BAR_WIDTH - 3) / 2);
const PLOT_START_COL = 14;
const AXIS_COL = 10;
const LABEL_END_COL = 7;

export const FONT_SIZE = 15;
export const LINE_HEIGHT = 20;
export const CHAR_WIDTH = FONT_SIZE * 0.6;
export const PAD_X = 20;
export const PAD_Y = 20;
export const SVG_WIDTH = Math.round(PAD_X * 2 + COLS * CHAR_WIDTH);
const TREEMAP_WIDTH = SVG_WIDTH - PAD_X * 2;
const TREEMAP_HEIGHT = 180;
const TREEMAP_GAP = 8;
const MODEL_LABEL_FONT_SIZE = 13;
const MODEL_LABEL_CHAR_WIDTH = 7.8;
const MODEL_LABEL_PADDING = 6;
const LEGEND_FONT_SIZE = 12;
const LEGEND_CHAR_WIDTH = 7.2;
const LEGEND_ROW_HEIGHT = 16;
const LEGEND_ITEM_GAP = 18;
const LEGEND_TOP_GAP = 10;

const FONT_STACK =
  "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Monaco, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', 'Courier New', monospace";

export const COLORS = {
  bg: "#0b0f14",
  frame: "#3d444d",
  title: "#7ee787",
  muted: "#6e7681",
  axis: "#484f58",
  label: "#8b949e",
  text: "#c9d1d9",
  bar: "#3fb950",
  barToday: "#7ee787",
  error: "#f85149",
} as const;

const MODEL_COLORS = [
  "#7ee787",
  "#58a6ff",
  "#bc8cff",
  "#f0883e",
  "#39c5cf",
  "#e3b341",
  "#f778ba",
  "#ff7b72",
  "#56d4dd",
  "#a5d6ff",
] as const;

const PARTIAL_BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇"];
const SPARK_BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

export interface Cell {
  ch: string;
  color: string;
  bold: boolean;
}

export type Segment = readonly [text: string, color: string, bold?: boolean];

export function createGrid(rows: number): Cell[][] {
  return Array.from({ length: rows }, () =>
    Array.from({ length: COLS }, () => ({ ch: " ", color: COLORS.text, bold: false })),
  );
}

export function put(grid: Cell[][], row: number, col: number, text: string, color: string, bold = false): number {
  let c = col;
  for (const ch of Array.from(text)) {
    if (row >= 0 && row < grid.length && c >= 0 && c < COLS) {
      grid[row]![c] = { ch, color, bold };
    }
    c++;
  }
  return c;
}

export function putRight(grid: Cell[][], row: number, endCol: number, text: string, color: string, bold = false): void {
  const length = Array.from(text).length;
  put(grid, row, endCol - length + 1, text, color, bold);
}

export function putSegments(grid: Cell[][], row: number, col: number, segments: readonly Segment[]): number {
  let c = col;
  for (const [text, color, bold] of segments) {
    c = put(grid, row, c, text, color, bold ?? false);
  }
  return c;
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function drawFrame(grid: Cell[][], rightText: string): void {
  const leftText = "capy usage";
  put(grid, 0, 0, "┌─ ", COLORS.frame);
  let c = put(grid, 0, 3, leftText, COLORS.title, true);
  c = put(grid, 0, c, " ", COLORS.frame);
  const fill = Math.max(0, COLS - 3 - leftText.length - 1 - 1 - rightText.length - 3);
  c = put(grid, 0, c, "─".repeat(fill), COLORS.frame);
  c = put(grid, 0, c, " ", COLORS.frame);
  c = put(grid, 0, c, rightText, COLORS.muted);
  put(grid, 0, c, " ─┐", COLORS.frame);

  const last = grid.length - 1;
  put(grid, last, 0, `└${"─".repeat(COLS - 2)}┘`, COLORS.frame);
  for (let r = 1; r < last; r++) {
    put(grid, r, 0, "│", COLORS.frame);
    put(grid, r, COLS - 1, "│", COLORS.frame);
  }
}

export function renderGrid(
  grid: Cell[][],
  title: string,
  chartRows?: { from: number; to: number },
  extra?: { height: number; render: (top: number) => string[] },
  overlay?: string[],
): string {
  const lines: string[] = [];
  let top = PAD_Y;

  for (let r = 0; r < grid.length; r++) {
    const cells = grid[r]!;
    const inChart = chartRows !== undefined && r >= chartRows.from && r <= chartRows.to;
    const isBaseline = chartRows !== undefined && r === chartRows.to + 1;
    const rowHeight = inChart ? FONT_SIZE : LINE_HEIGHT;
    const y = top + FONT_SIZE - (isBaseline ? 7 : 0);
    const spans: string[] = [];
    let start = 0;
    while (start < COLS) {
      let end = start + 1;
      while (end < COLS && cells[end]!.color === cells[start]!.color && cells[end]!.bold === cells[start]!.bold) {
        end++;
      }
      const text = cells
        .slice(start, end)
        .map((cell) => cell.ch)
        .join("");
      const attrs = [`fill="${cells[start]!.color}"`];
      if (cells[start]!.bold) attrs.push('font-weight="700"');
      spans.push(`<tspan ${attrs.join(" ")}>${escapeXml(text)}</tspan>`);
      start = end;
    }

    lines.push(`<text x="${PAD_X}" y="${y}" xml:space="preserve">${spans.join("")}</text>`);
    top += rowHeight;
  }

  const baseHeight = top + PAD_Y;
  const height = baseHeight + (extra?.height ?? 0);
  const extraLines = extra ? extra.render(baseHeight) : [];

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${height}" viewBox="0 0 ${SVG_WIDTH} ${height}" role="img" aria-label="${escapeXml(title)}">`,
    `<title>${escapeXml(title)}</title>`,
    `<rect width="${SVG_WIDTH}" height="${height}" fill="${COLORS.bg}"/>`,
    ...(overlay ?? []),
    `<g font-family="${FONT_STACK}" font-size="${FONT_SIZE}" font-weight="400">`,
    ...lines,
    `</g>`,
    ...extraLines,
    `</svg>`,
  ].join("\n");
}

function formatCoord(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, "");
}

function formatShare(share: number): string {
  const percent = share * 100;
  if (percent < 0.1) return "<0.1%";
  return `${percent.toFixed(1).replace(/\.0$/, "")}%`;
}

export function clipLabel(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function pointInPolygon(polygon: readonly TreemapPoint[], x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (Math.abs(cross) < 1e-9) continue;
    const edgeSign = cross > 0 ? 1 : -1;
    if (sign === 0) sign = edgeSign;
    else if (sign !== edgeSign) return false;
  }
  return true;
}

function labelFits(polygon: readonly TreemapPoint[], cx: number, cy: number, width: number, height: number): boolean {
  const halfW = width / 2 + MODEL_LABEL_PADDING;
  const halfH = height / 2 + MODEL_LABEL_PADDING;
  const corners: TreemapPoint[] = [
    { x: cx - halfW, y: cy - halfH },
    { x: cx + halfW, y: cy - halfH },
    { x: cx + halfW, y: cy + halfH },
    { x: cx - halfW, y: cy + halfH },
  ];
  return corners.every((corner) => pointInPolygon(polygon, corner.x, corner.y));
}

interface ModelTreemapLabel {
  x: number;
  y: number;
  text: string;
}

interface ModelTreemapLegendItem {
  x: number;
  y: number;
  color: string;
  text: string;
}

function buildModelTreemap(snapshot: UsageSnapshot): { height: number; render: (top: number) => string[] } | null {
  const models = (snapshot.models ?? []).filter((model) => model.tokens > 0);
  if (models.length === 0) return null;
  const cells = voronoiTreemap(
    models.map((model) => model.tokens),
    TREEMAP_WIDTH,
    TREEMAP_HEIGHT,
  );
  if (cells.length === 0) return null;

  const total = models.reduce((sum, model) => sum + model.tokens, 0);
  const colors = models.map((_, index) => MODEL_COLORS[index % MODEL_COLORS.length]!);
  const labels: ModelTreemapLabel[] = [];
  const unlabeled: { model: (typeof models)[number]; color: string; share: number }[] = [];

  cells.forEach((cell, index) => {
    const model = models[index]!;
    const share = model.tokens / total;
    const centroid = polygonCentroid(cell.points);
    const text = `${clipLabel(model.label, 48)} · ${formatShare(share)}`;
    const width = Array.from(text).length * MODEL_LABEL_CHAR_WIDTH;
    if (centroid && labelFits(cell.points, centroid.x, centroid.y, width, MODEL_LABEL_FONT_SIZE)) {
      labels.push({ x: centroid.x, y: centroid.y, text });
    } else {
      unlabeled.push({ model, color: colors[index]!, share });
    }
  });

  const legendItems: ModelTreemapLegendItem[] = [];
  let legendX = 0;
  let legendRow = 0;
  for (const item of unlabeled) {
    const text = `${clipLabel(item.model.label, 48)} ${formatShare(item.share)}`;
    const width = 10 + Array.from(text).length * LEGEND_CHAR_WIDTH;
    if (legendX > 0 && legendX + width > TREEMAP_WIDTH) {
      legendX = 0;
      legendRow++;
    }
    legendItems.push({
      x: legendX,
      y: legendRow * LEGEND_ROW_HEIGHT,
      color: item.color,
      text,
    });
    legendX += width + LEGEND_ITEM_GAP;
  }
  const legendHeight = legendItems.length > 0 ? LEGEND_TOP_GAP + (legendRow + 1) * LEGEND_ROW_HEIGHT : 0;
  const height = TREEMAP_GAP + TREEMAP_HEIGHT + legendHeight + PAD_Y;

  return {
    height,
    render: (top: number) => {
      const lines = [
        `<g transform="translate(${PAD_X} ${top + TREEMAP_GAP})" stroke="${COLORS.bg}" stroke-width="2" stroke-linejoin="round">`,
      ];
      cells.forEach((cell, index) => {
        const points = cell.points.map((point) => `${formatCoord(point.x)},${formatCoord(point.y)}`).join(" ");
        lines.push(`<polygon points="${points}" fill="${colors[index]}"/>`);
      });
      lines.push(`</g>`);

      if (labels.length > 0) {
        lines.push(
          `<g transform="translate(${PAD_X} ${top + TREEMAP_GAP})" font-family="${FONT_STACK}" font-size="${MODEL_LABEL_FONT_SIZE}" font-weight="700" text-anchor="middle">`,
        );
        for (const label of labels) {
          lines.push(
            `<text x="${formatCoord(label.x)}" y="${formatCoord(label.y + MODEL_LABEL_FONT_SIZE * 0.35)}" fill="${COLORS.bg}">${escapeXml(label.text)}</text>`,
          );
        }
        lines.push(`</g>`);
      }

      if (legendItems.length > 0) {
        lines.push(
          `<g transform="translate(${PAD_X} ${top + TREEMAP_GAP + TREEMAP_HEIGHT + LEGEND_TOP_GAP})" font-family="${FONT_STACK}" font-size="${LEGEND_FONT_SIZE}">`,
        );
        for (const item of legendItems) {
          lines.push(
            `<rect x="${formatCoord(item.x)}" y="${formatCoord(item.y)}" width="8" height="8" rx="1" fill="${item.color}"/>`,
          );
          lines.push(
            `<text x="${formatCoord(item.x + 12)}" y="${formatCoord(item.y + 9)}" fill="${COLORS.label}">${escapeXml(item.text)}</text>`,
          );
        }
        lines.push(`</g>`);
      }
      return lines;
    },
  };
}

function totalTokens(day: DayUsage): number {
  return day.inputTokens + day.outputTokens;
}

function sparkline(days: readonly DayUsage[], maxTokens: number): string {
  return days
    .map((day) => {
      const value = totalTokens(day);
      if (value <= 0 || maxTokens <= 0) return " ";
      const level = Math.max(1, Math.min(7, Math.round((value / maxTokens) * 7)));
      return SPARK_BLOCKS[level]!;
    })
    .join("");
}

export interface UsageSvgOptions {
  updatedAt?: Date | string | number;
}

const USAGE_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatUpdatedAt(value: Date | string | number | undefined): string | undefined {
  if (value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = USAGE_MONTHS[date.getUTCMonth()] ?? "";
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  return `${day} ${month} ${date.getUTCFullYear()} ${hours}:${minutes} UTC`;
}

export function renderUsageSvg(snapshot: UsageSnapshot, options: UsageSvgOptions = {}): string {
  const days = snapshot.days.slice(0, DAY_SLOTS);
  const grid = createGrid(ROWS);
  const updated = formatUpdatedAt(options.updatedAt);
  drawFrame(grid, updated ? `last 7 days · updated ${updated}` : "last 7 days · UTC");

  const totalInput = days.reduce((sum, day) => sum + day.inputTokens, 0);
  const totalOutput = days.reduce((sum, day) => sum + day.outputTokens, 0);
  const totalCacheRead = days.reduce((sum, day) => sum + day.cacheReadTokens, 0);
  const total = totalInput + totalOutput;
  const values = days.map(totalTokens);
  const maxTokens = Math.max(0, ...values);
  const axisMax = niceMax(maxTokens);
  const peakIndex = values.indexOf(maxTokens);
  const peakDay = peakIndex >= 0 ? days[peakIndex] : undefined;

  for (let row = 0; row < CHART_ROWS; row++) {
    const gridRow = CHART_ROW_START + row;
    put(grid, gridRow, AXIS_COL, "┤", COLORS.axis);

    if (row % 3 === 0) {
      const axisValue = (axisMax * (CHART_ROWS - row)) / CHART_ROWS;
      putRight(grid, gridRow, LABEL_END_COL, formatTokens(axisValue), COLORS.label);
    }

    for (let slot = 0; slot < days.length && slot < DAY_SLOTS; slot++) {
      const value = values[slot] ?? 0;
      const eighths = value > 0 ? Math.max(1, Math.round((value / axisMax) * CHART_ROWS * 8)) : 0;
      const bottomIndex = CHART_ROWS - 1 - row;
      const cellEighths = Math.max(0, Math.min(8, eighths - bottomIndex * 8));
      if (cellEighths === 0) continue;

      const ch = cellEighths === 8 ? "█" : PARTIAL_BLOCKS[cellEighths - 1]!;
      const color = slot === days.length - 1 ? COLORS.barToday : COLORS.bar;
      put(grid, gridRow, PLOT_START_COL + slot * SLOT_WIDTH, ch.repeat(BAR_WIDTH), color);
    }
  }

  const baselineRow = CHART_ROW_START + CHART_ROWS;
  putRight(grid, baselineRow, LABEL_END_COL, "0", COLORS.label);
  put(grid, baselineRow, AXIS_COL, "┼", COLORS.axis);
  put(grid, baselineRow, AXIS_COL + 1, "─", COLORS.axis);
  for (let col = PLOT_START_COL; col < COLS - 1; col++) {
    const offset = col - PLOT_START_COL;
    const isTick =
      offset % SLOT_WIDTH === BAR_CENTER_OFFSET && offset <= (DAY_SLOTS - 1) * SLOT_WIDTH + BAR_CENTER_OFFSET;
    put(grid, baselineRow, col, isTick ? "┬" : "─", COLORS.axis);
  }

  const labelsRow = baselineRow + 1;
  for (let slot = 0; slot < days.length && slot < DAY_SLOTS; slot++) {
    const day = days[slot]!;
    const isToday = slot === days.length - 1;
    put(
      grid,
      labelsRow,
      PLOT_START_COL + LABEL_OFFSET + slot * SLOT_WIDTH,
      weekdayShort(day.date),
      isToday ? COLORS.text : COLORS.label,
      isToday,
    );
  }

  const summaryRow = labelsRow + 2;
  putSegments(grid, summaryRow, 2, [
    ["total ", COLORS.label],
    [formatTokens(total), COLORS.title, true],
    [" tokens · in ", COLORS.label],
    [formatTokens(totalInput), COLORS.text],
    [" (cache ", COLORS.label],
    [formatTokens(totalCacheRead), COLORS.muted],
    [") · out ", COLORS.label],
    [formatTokens(totalOutput), COLORS.text],
  ]);

  const statsRow = summaryRow + 1;
  const stats: Segment[] = [
    ["avg ", COLORS.label],
    [formatTokens(total / DAY_SLOTS), COLORS.text],
    ["/day · peak ", COLORS.label],
  ];
  if (maxTokens > 0 && peakDay) {
    stats.push([`${dateShort(peakDay.date)} `, COLORS.text], [formatTokens(maxTokens), COLORS.title, true]);
  } else {
    stats.push(["—", COLORS.muted]);
  }
  putSegments(grid, statsRow, 2, stats);

  const sparkRow = statsRow + 1;
  putSegments(grid, sparkRow, 2, [
    ["spark ", COLORS.label],
    [sparkline(days, maxTokens), COLORS.bar],
    [" tokens/day", COLORS.muted],
  ]);

  const title = `Capy token usage over the last 7 days (UTC): ${formatTokens(total)} tokens`;
  return renderGrid(
    grid,
    title,
    { from: CHART_ROW_START, to: CHART_ROW_START + CHART_ROWS - 1 },
    buildModelTreemap(snapshot) ?? undefined,
  );
}

export interface ErrorSvgOptions {
  frameTitle?: string;
  titlePrefix?: string;
}

export function renderErrorSvg(message: string, detail?: string, options: ErrorSvgOptions = {}): string {
  const grid = createGrid(5);
  drawFrame(grid, options.frameTitle ?? "error");

  const clip = (text: string, max: number): string => {
    const chars = Array.from(text);
    return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
  };

  putSegments(grid, 2, 2, [
    ["[ERR] ", COLORS.error, true],
    [clip(message, 58), COLORS.text],
  ]);
  if (detail) {
    put(grid, 3, 8, clip(detail, 58), COLORS.muted);
  }

  return renderGrid(grid, `${options.titlePrefix ?? "Capy usage error"}: ${message}`);
}
