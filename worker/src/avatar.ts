import { decode as decodeJpeg } from "jpeg-js";

export const AVATAR_SIZE = 36;

const MAX_IMAGE_BYTES = 2_000_000;
const MAX_IMAGE_DIMENSION = 1024;
const AVATAR_BG = [11, 15, 20] as const;

export interface DecodedImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface AvatarPixels {
  size: number;
  pixels: Uint8Array;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isPng(bytes: Uint8Array): boolean {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return bytes.length > 8 && signature.every((byte, index) => bytes[index] === byte);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
  );
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

async function decodePng(bytes: Uint8Array): Promise<DecodedImage | null> {
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const idat: Uint8Array[] = [];

  while (offset + 8 <= bytes.length) {
    const length = readUint32(bytes, offset);
    const type = String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;
    const chunk = bytes.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = readUint32(chunk, 0);
      height = readUint32(chunk, 4);
      bitDepth = chunk[8]!;
      colorType = chunk[9]!;
      interlace = chunk[12]!;
    } else if (type === "PLTE") {
      palette = chunk.slice();
    } else if (type === "tRNS") {
      transparency = chunk.slice();
    } else if (type === "IDAT") {
      idat.push(chunk.slice());
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) return null;
  if (bitDepth !== 8 || interlace !== 0) return null;
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 || colorType === 3 ? 1 : 0;
  if (channels === 0) return null;
  if (colorType === 3 && !palette) return null;

  const raw = await inflate(concatBytes(idat));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;

  const out = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]!;
    const line = raw.subarray(pos, pos + stride);
    pos += stride;
    const current = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? current[x - channels]! : 0;
      const b = previous[x]!;
      const c = x >= channels ? previous[x - channels]! : 0;
      const rawByte = line[x]!;
      switch (filter) {
        case 0:
          current[x] = rawByte;
          break;
        case 1:
          current[x] = (rawByte + a) & 0xff;
          break;
        case 2:
          current[x] = (rawByte + b) & 0xff;
          break;
        case 3:
          current[x] = (rawByte + ((a + b) >> 1)) & 0xff;
          break;
        case 4:
          current[x] = (rawByte + paeth(a, b, c)) & 0xff;
          break;
        default:
          return null;
      }
    }

    for (let x = 0; x < width; x++) {
      const base = (y * width + x) * 4;
      if (colorType === 6) {
        out[base] = current[x * 4]!;
        out[base + 1] = current[x * 4 + 1]!;
        out[base + 2] = current[x * 4 + 2]!;
        out[base + 3] = current[x * 4 + 3]!;
      } else if (colorType === 2) {
        out[base] = current[x * 3]!;
        out[base + 1] = current[x * 3 + 1]!;
        out[base + 2] = current[x * 3 + 2]!;
        out[base + 3] = 255;
      } else if (colorType === 4) {
        const value = current[x * 2]!;
        out[base] = value;
        out[base + 1] = value;
        out[base + 2] = value;
        out[base + 3] = current[x * 2 + 1]!;
      } else if (colorType === 0) {
        const value = current[x]!;
        out[base] = value;
        out[base + 1] = value;
        out[base + 2] = value;
        out[base + 3] = 255;
      } else {
        const index = current[x]!;
        out[base] = palette![index * 3] ?? 0;
        out[base + 1] = palette![index * 3 + 1] ?? 0;
        out[base + 2] = palette![index * 3 + 2] ?? 0;
        out[base + 3] = transparency && index < transparency.length ? transparency[index]! : 255;
      }
    }
    previous = current;
  }

  return { width, height, data: out };
}

export async function decodeImage(bytes: Uint8Array): Promise<DecodedImage | null> {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
  try {
    if (isJpeg(bytes)) {
      const decoded = decodeJpeg(bytes, {
        useTArray: true,
        formatAsRGBA: true,
        maxResolutionInMP: 4,
        maxMemoryUsageInMB: 16,
      });
      return { width: decoded.width, height: decoded.height, data: decoded.data };
    }
    if (isPng(bytes)) return await decodePng(bytes);
  } catch {
    return null;
  }
  return null;
}

export function sampleAvatar(image: DecodedImage, size = AVATAR_SIZE): AvatarPixels {
  const pixels = new Uint8Array(size * size * 3);
  for (let py = 0; py < size; py++) {
    const y0 = Math.min(image.height - 1, Math.floor((py * image.height) / size));
    const y1 = Math.max(y0 + 1, Math.min(image.height, Math.floor(((py + 1) * image.height) / size)));
    for (let px = 0; px < size; px++) {
      const x0 = Math.min(image.width - 1, Math.floor((px * image.width) / size));
      const x1 = Math.max(x0 + 1, Math.min(image.width, Math.floor(((px + 1) * image.width) / size)));
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * image.width + x) * 4;
          const alpha = (image.data[i + 3] ?? 255) / 255;
          r += (image.data[i] ?? 0) * alpha + AVATAR_BG[0] * (1 - alpha);
          g += (image.data[i + 1] ?? 0) * alpha + AVATAR_BG[1] * (1 - alpha);
          b += (image.data[i + 2] ?? 0) * alpha + AVATAR_BG[2] * (1 - alpha);
          count++;
        }
      }
      const out = (py * size + px) * 3;
      pixels[out] = Math.round(r / count);
      pixels[out + 1] = Math.round(g / count);
      pixels[out + 2] = Math.round(b / count);
    }
  }
  return { size, pixels };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (h % 1) * 6;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r, g, b] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function fallbackIdenticon(seed: string, size = AVATAR_SIZE): AvatarPixels {
  let hash = 2166136261;
  for (const ch of seed) {
    hash ^= ch.codePointAt(0)!;
    hash = Math.imul(hash, 16777619);
  }
  const [r, g, b] = hslToRgb(((hash >>> 0) % 360) / 360, 0.65, 0.6);
  const pixels = new Uint8Array(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    pixels[i * 3] = AVATAR_BG[0];
    pixels[i * 3 + 1] = AVATAR_BG[1];
    pixels[i * 3 + 2] = AVATAR_BG[2];
  }

  const cells = 5;
  const cell = Math.max(1, Math.floor(size / (cells + 3)));
  const margin = Math.floor((size - cell * cells) / 2);
  let state = hash >>> 0;
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx <= Math.floor(cells / 2); cx++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      if ((state & 1) === 0) continue;
      const columns = cx === cells - 1 - cx ? [cx] : [cx, cells - 1 - cx];
      for (const col of columns) {
        const x0 = margin + col * cell;
        const y0 = margin + cy * cell;
        for (let y = y0; y < y0 + cell; y++) {
          for (let x = x0; x < x0 + cell; x++) {
            const i = (y * size + x) * 3;
            pixels[i] = r;
            pixels[i + 1] = g;
            pixels[i + 2] = b;
          }
        }
      }
    }
  }
  return { size, pixels };
}
