import { strict as assert } from "node:assert";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { encode as encodeJpeg } from "jpeg-js";
import { AVATAR_SIZE, decodeImage, fallbackIdenticon, sampleAvatar } from "../src/avatar.ts";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function makePng(width: number, height: number, rows: number[][]): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = new Uint8Array(height * (1 + width * 4));
  rows.forEach((row, y) => {
    raw[y * (1 + width * 4)] = 0;
    raw.set(row, y * (1 + width * 4) + 1);
  });
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", new Uint8Array(deflateSync(raw))),
    pngChunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

test("decodeImage decodes a PNG into RGBA pixels", async () => {
  const png = makePng(2, 1, [
    [255, 0, 0, 255, 0, 128, 255, 255],
  ]);
  const image = await decodeImage(png);
  assert.ok(image);
  assert.equal(image.width, 2);
  assert.equal(image.height, 1);
  assert.deepEqual([...image.data.subarray(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...image.data.subarray(4, 8)], [0, 128, 255, 255]);
});

test("decodeImage decodes a JPEG into RGBA pixels", async () => {
  const width = 8;
  const height = 8;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 220;
    data[i * 4 + 1] = 40;
    data[i * 4 + 2] = 20;
    data[i * 4 + 3] = 255;
  }
  const jpeg = new Uint8Array(encodeJpeg({ width, height, data }, 90).data);
  const image = await decodeImage(jpeg);
  assert.ok(image);
  assert.equal(image.width, width);
  assert.equal(image.height, height);
  assert.ok(Math.abs(image.data[0]! - 220) < 20);
  assert.ok(Math.abs(image.data[1]! - 40) < 20);
  assert.ok(Math.abs(image.data[2]! - 20) < 20);
});

test("decodeImage rejects unknown and truncated data", async () => {
  assert.equal(await decodeImage(new Uint8Array([1, 2, 3, 4])), null);
  assert.equal(await decodeImage(new Uint8Array()), null);
  assert.equal(await decodeImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), null);
});

test("sampleAvatar downsamples to the requested size", () => {
  const data = new Uint8Array([
    255, 0, 0, 255, 0, 0, 255, 255,
    255, 0, 0, 255, 0, 0, 255, 255,
  ]);
  const pixels = sampleAvatar({ width: 2, height: 2, data }, 2);
  assert.equal(pixels.size, 2);
  assert.deepEqual([...pixels.pixels.subarray(0, 3)], [255, 0, 0]);
  assert.deepEqual([...pixels.pixels.subarray(3, 6)], [0, 0, 255]);
});

test("fallbackIdenticon is deterministic and symmetric", () => {
  const first = fallbackIdenticon("jtpotato");
  const second = fallbackIdenticon("jtpotato");
  assert.equal(first.size, AVATAR_SIZE);
  assert.deepEqual(first.pixels, second.pixels);
  const different = fallbackIdenticon("someone-else");
  assert.notDeepEqual(first.pixels, different.pixels);
  for (let y = 0; y < first.size; y++) {
    for (let x = 0; x < first.size; x++) {
      const left: number = (y * first.size + x) * 3;
      const right: number = (y * first.size + (first.size - 1 - x)) * 3;
      assert.deepEqual(
        [first.pixels[left], first.pixels[left + 1], first.pixels[left + 2]],
        [first.pixels[right], first.pixels[right + 1], first.pixels[right + 2]],
      );
    }
  }
});
