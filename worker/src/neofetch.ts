import type { AvatarPixels } from "./avatar.ts";
import { AVATAR_SIZE } from "./avatar.ts";
import type { GitHubSnapshot } from "./github.ts";
import {
  CHAR_WIDTH,
  COLORS,
  LINE_HEIGHT,
  PAD_X,
  PAD_Y,
  clipLabel,
  createGrid,
  put,
  putSegments,
  renderGrid,
  type Segment,
} from "./svg.ts";

const AVATAR_START_COL = 3;
const AVATAR_TOP_ROW = 2;
const AVATAR_PIXEL = 8;
const STATS_COL = 38;
const STATS_MAX_CHARS = 36;
const STATS_COL_GAP = 4;
const STATS_COL_B = STATS_COL + STATS_MAX_CHARS + STATS_COL_GAP;
const STATS_TWO_COL_MIN = 9;
const PROMPT_PATH = "~";
const PROMPT_BLUE = "#58a6ff";
const NEOFETCH_ACCENTS = ["#7ee787", "#58a6ff", "#bc8cff", "#f0883e", "#39c5cf", "#e3b341", "#f778ba"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface StatLine {
  key: string;
  value: string;
}

function promptSegments(login: string): Segment[] {
  return [
    [`${login}@macbook`, COLORS.title, true],
    [" ", COLORS.text],
    [PROMPT_PATH, PROMPT_BLUE, true],
    [" % ", COLORS.text],
  ];
}

function formatJoined(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  return `${MONTHS[date.getUTCMonth()] ?? ""} ${date.getUTCFullYear()}`;
}

function formatCompactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 1000) return String(Math.round(value));
  const units = ["k", "M", "B"] as const;
  let scaled = value;
  let unitIndex = -1;
  while (scaled >= 1000 && unitIndex < units.length - 1) {
    scaled /= 1000;
    unitIndex++;
  }
  return `${scaled.toFixed(1).replace(/\.0+$/, "")}${units[unitIndex]}`;
}

function stripUrl(value: string): string {
  return value.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function buildStats(snapshot: GitHubSnapshot): { header: string; lines: StatLine[] } {
  const { profile, repos } = snapshot;
  const lines: StatLine[] = [];
  if (profile.name) lines.push({ key: "Name", value: profile.name });
  if (profile.location) lines.push({ key: "Location", value: profile.location });
  if (profile.company) lines.push({ key: "Company", value: profile.company });
  if (profile.blog) lines.push({ key: "Website", value: stripUrl(profile.blog) });
  if (profile.twitterUsername) lines.push({ key: "Twitter", value: `@${profile.twitterUsername}` });
  const joined = formatJoined(profile.createdAt);
  if (joined) lines.push({ key: "Joined", value: joined });
  lines.push({ key: "Repos", value: String(profile.publicRepos) });
  if (profile.publicGists > 0) lines.push({ key: "Gists", value: String(profile.publicGists) });
  lines.push({ key: "Followers", value: String(profile.followers) });
  lines.push({ key: "Following", value: String(profile.following) });
  if (repos) {
    if (repos.stars > 0) lines.push({ key: "Stars", value: String(repos.stars) });
    if (repos.topRepo) lines.push({ key: "Top repo", value: `${repos.topRepo.name} ★ ${repos.topRepo.stars}` });
    if (repos.topLanguage) lines.push({ key: "Top lang", value: repos.topLanguage });
  }
  if (snapshot.activity) {
    if (snapshot.activity.commits !== undefined) {
      lines.push({ key: "Commits", value: String(snapshot.activity.commits) });
    }
    if (snapshot.activity.linesAdded !== undefined && snapshot.activity.linesRemoved !== undefined) {
      lines.push({
        key: "Lines",
        value: `+${formatCompactCount(snapshot.activity.linesAdded)} / -${formatCompactCount(snapshot.activity.linesRemoved)}`,
      });
    }
  }
  if (profile.bio) lines.push({ key: "Bio", value: profile.bio });
  return { header: `${profile.login}@github`, lines };
}

function quantize(value: number): number {
  return Math.min(255, Math.round(value / 8) * 8);
}

function hexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}

function pixelColors(avatar: AvatarPixels): string[] {
  const { size, pixels } = avatar;
  const colors = new Array<string>(size * size);
  for (let i = 0; i < size * size; i++) {
    const r = quantize(pixels[i * 3] ?? 0);
    const g = quantize(pixels[i * 3 + 1] ?? 0);
    const b = quantize(pixels[i * 3 + 2] ?? 0);
    colors[i] = `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
  }
  return colors;
}

function renderAvatarOverlay(avatar: AvatarPixels, x: number, y: number): string[] {
  const { size } = avatar;
  const colors = pixelColors(avatar);
  const lines = [`<g shape-rendering="crispEdges">`];
  for (let row = 0; row < size; row++) {
    let runStart = 0;
    let runColor = colors[row * size]!;
    for (let col = 1; col <= size; col++) {
      const color = col < size ? colors[row * size + col]! : "";
      if (col === size || color !== runColor) {
        lines.push(
          `<rect x="${x + runStart * AVATAR_PIXEL}" y="${y + row * AVATAR_PIXEL}" width="${(col - runStart) * AVATAR_PIXEL}" height="${AVATAR_PIXEL}" fill="${runColor}"/>`,
        );
        runStart = col;
        runColor = color;
      }
    }
  }
  lines.push("</g>");
  return lines;
}

export function renderNeofetchSvg(snapshot: GitHubSnapshot): string {
  const { profile, avatar } = snapshot;
  const login = profile.login;
  const stats = buildStats(snapshot);
  const avatarHeight = AVATAR_SIZE * AVATAR_PIXEL;
  const useTwoColumns = stats.lines.length >= STATS_TWO_COL_MIN;
  const splitIndex = useTwoColumns ? Math.ceil(stats.lines.length / 2) : stats.lines.length;
  const columnALines = stats.lines.slice(0, splitIndex);
  const columnBLines = stats.lines.slice(splitIndex);
  const outputRows = Math.max(
    Math.ceil(avatarHeight / LINE_HEIGHT),
    2 + Math.max(columnALines.length, columnBLines.length),
  );
  const promptRow = AVATAR_TOP_ROW + outputRows + 1;
  const grid = createGrid(promptRow + 1);

  putSegments(grid, 0, 2, [...promptSegments(login), ["neofetch", COLORS.text, true]]);

  put(grid, AVATAR_TOP_ROW, STATS_COL, clipLabel(stats.header, STATS_MAX_CHARS), COLORS.title, true);
  put(
    grid,
    AVATAR_TOP_ROW + 1,
    STATS_COL,
    "-".repeat(Math.min(Array.from(stats.header).length, STATS_MAX_CHARS)),
    COLORS.frame,
  );
  stats.lines.forEach((line, index) => {
    const accent = NEOFETCH_ACCENTS[index % NEOFETCH_ACCENTS.length]!;
    const keyText = `${line.key}: `;
    const value = clipLabel(line.value, Math.max(0, STATS_MAX_CHARS - Array.from(keyText).length));
    const isSecondColumn = index >= splitIndex;
    const col = isSecondColumn ? STATS_COL_B : STATS_COL;
    const row = AVATAR_TOP_ROW + 2 + (isSecondColumn ? index - splitIndex : index);
    putSegments(grid, row, col, [
      [keyText, accent, true],
      [value, COLORS.text],
    ]);
  });

  putSegments(grid, promptRow, 2, [...promptSegments(login), ["█", COLORS.title]]);

  const avatarX = PAD_X + AVATAR_START_COL * CHAR_WIDTH;
  const avatarY = PAD_Y + AVATAR_TOP_ROW * LINE_HEIGHT + 2;
  const overlay = renderAvatarOverlay(avatar, Math.round(avatarX), avatarY);

  const title = `${login}'s GitHub profile as neofetch output: ${profile.publicRepos} repos, ${profile.followers} followers`;
  return renderGrid(grid, title, undefined, undefined, overlay);
}
