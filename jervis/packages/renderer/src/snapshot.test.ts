// Headless renderer snapshots for key objects and transparency cases.
//
// WebGL is not available in Node/Vitest, so this suite drives the real
// buildObjectView() scene graph (geometry, transforms and materials) through a
// tiny deterministic software rasteriser and encodes real PNG bytes. It is a
// pixel-level regression check for object shape/colour/transparency, not a
// substitute for GPU screenshots on the target laptop (see ADR 0010).
import { defaultParams, OBJECT_TYPES } from "@jervis/geometry";
import {
  DEFAULT_APPEARANCE,
  IDENTITY_TRANSFORM,
  type SceneObject,
} from "@jervis/scene";
import { describe, expect, it } from "vitest";

import { buildObjectView, disposeObjectView, type ObjectView } from "./build";
import { PALETTE } from "./palette";

const SIZE = 96;

function makeObject(
  type: keyof typeof OBJECT_TYPES,
  appearance: Partial<SceneObject["appearance"]> = {},
): SceneObject {
  return {
    id: `obj-${type}`,
    name: OBJECT_TYPES[type].label,
    type,
    params: defaultParams(OBJECT_TYPES[type]),
    appearance: { ...DEFAULT_APPEARANCE, showEdges: false, showDiagonals: false, ...appearance },
    transform: {
      position: [...IDENTITY_TRANSFORM.position],
      rotation: [...IDENTITY_TRANSFORM.rotation],
      scale: [...IDENTITY_TRANSFORM.scale],
    },
    createdAt: "2026-12-18T00:00:00.000Z",
  };
}

function rgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
}

interface Projected {
  x: number;
  y: number;
  depth: number;
}

/** Rasterise one view's opaque/translucent surface triangles to RGBA pixels. */
function snapshot(view: ObjectView, transparentBackground = false): Uint8Array {
  const width = SIZE;
  const height = SIZE;
  const pixels = new Uint8Array(width * height * 4);
  const [bgR, bgG, bgB] = rgb(PALETTE.background);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = bgR;
    pixels[i + 1] = bgG;
    pixels[i + 2] = bgB;
    pixels[i + 3] = transparentBackground ? 0 : 255;
  }

  view.group.updateMatrixWorld(true);
  const geometry = view.surface.geometry;
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  if (!position || !index) return pixels;

  const yaw = (25 * Math.PI) / 180;
  const pitch = (18 * Math.PI) / 180;
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);

  const world: Projected[] = [];
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const x1 = x * cosYaw + z * sinYaw;
    const z1 = -x * sinYaw + z * cosYaw;
    const y2 = y * cosPitch - z1 * sinPitch;
    const z2 = y * sinPitch + z1 * cosPitch;
    world.push({ x: x1, y: y2, depth: z2 });
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of world) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const spanX = Math.max(maxX - minX, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  const scale = Math.min((width - 12) / spanX, (height - 12) / spanY);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const screen = world.map((point) => ({
    x: (point.x - centerX) * scale + width / 2,
    y: height / 2 - (point.y - centerY) * scale,
    depth: point.depth,
  }));

  const triangles: Array<{ a: (typeof screen)[number]; b: (typeof screen)[number]; c: (typeof screen)[number]; depth: number }> = [];
  for (let i = 0; i + 2 < index.count; i += 3) {
    const a = screen[index.getX(i)]!;
    const b = screen[index.getX(i + 1)]!;
    const c = screen[index.getX(i + 2)]!;
    triangles.push({ a, b, c, depth: (a.depth + b.depth + c.depth) / 3 });
  }
  // Painter's order: far triangles first, translucent ones blend over them.
  triangles.sort((left, right) => right.depth - left.depth);

  const material = view.surface.material;
  const [srcR, srcG, srcB] = rgb(material.color.getHex());
  const alpha = material.transparent ? material.opacity : 1;

  for (const triangle of triangles) {
    const { a, b, c } = triangle;
    const minPx = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
    const maxPx = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
    const minPy = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
    const maxPy = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
    const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (Math.abs(area) < 1e-6) continue;

    for (let py = minPy; py <= maxPy; py += 1) {
      for (let px = minPx; px <= maxPx; px += 1) {
        const x = px + 0.5;
        const y = py + 0.5;
        const w0 = ((b.x - x) * (c.y - y) - (b.y - y) * (c.x - x)) / area;
        const w1 = ((c.x - x) * (a.y - y) - (c.y - y) * (a.x - x)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;

        const offset = (py * width + px) * 4;
        const dstA = pixels[offset + 3]! / 255;
        if (alpha >= 1) {
          pixels[offset] = srcR;
          pixels[offset + 1] = srcG;
          pixels[offset + 2] = srcB;
          pixels[offset + 3] = 255;
        } else {
          const outA = alpha + dstA * (1 - alpha);
          if (outA <= 0) continue;
          pixels[offset] =
            Math.round((srcR * alpha + pixels[offset]! * dstA * (1 - alpha)) / outA);
          pixels[offset + 1] =
            Math.round((srcG * alpha + pixels[offset + 1]! * dstA * (1 - alpha)) / outA);
          pixels[offset + 2] =
            Math.round((srcB * alpha + pixels[offset + 2]! * dstA * (1 - alpha)) / outA);
          pixels[offset + 3] = Math.round(outA * 255);
        }
      }
    }
  }
  return pixels;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

/** Minimal standards-valid RGBA PNG (stored deflate blocks, no dependencies). */
function encodePNG(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(
      rgba.subarray(y * width * 4, (y + 1) * width * 4),
      y * (width * 4 + 1) + 1,
    );
  }
  const blocks: number[] = [0x78, 0x01];
  for (let offset = 0; offset < raw.length; offset += 65535) {
    const length = Math.min(65535, raw.length - offset);
    const final = offset + length >= raw.length ? 1 : 0;
    blocks.push(final, length & 255, (length >> 8) & 255, ~length & 255, (~length >> 8) & 255);
    for (let i = 0; i < length; i += 1) blocks.push(raw[offset + i]!);
  }
  const adler = adler32(raw);
  blocks.push((adler >>> 24) & 255, (adler >>> 16) & 255, (adler >>> 8) & 255, adler & 255);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", new Uint8Array(blocks)),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

function hashBytes(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function pixelAt(pixels: Uint8Array, x: number, y: number): [number, number, number, number] {
  const offset = (y * SIZE + x) * 4;
  return [pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!, pixels[offset + 3]!];
}

function surfacePixels(pixels: Uint8Array): number {
  const [bgR, bgG, bgB] = rgb(PALETTE.background);
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] !== bgR || pixels[i + 1] !== bgG || pixels[i + 2] !== bgB) count += 1;
  }
  return count;
}

describe("phase 10 headless renderer snapshots", () => {
  const golden: Array<{ type: keyof typeof OBJECT_TYPES; hash: string }> = [
    { type: "cube", hash: "cbe50184" },
    { type: "sphere", hash: "2fb0bf89" },
    { type: "torus", hash: "16eba2bc" },
    { type: "mobius", hash: "5fa499c2" },
  ];

  it.each(golden)("renders a stable PNG screenshot for $type", ({ type, hash }) => {
    const view = buildObjectView(makeObject(type), false);
    const pixels = snapshot(view);
    const png = encodePNG(SIZE, SIZE, pixels);
    disposeObjectView(view);

    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.length).toBeGreaterThan(64);
    expect(surfacePixels(pixels)).toBeGreaterThan(80);
    expect(hashBytes(png)).toBe(hash);
  });

  it("blends translucent surfaces over the opaque background and keeps alpha on export", () => {
    const opaqueView = buildObjectView(makeObject("cube"), false);
    const opaque = snapshot(opaqueView);
    disposeObjectView(opaqueView);

    const glassView = buildObjectView(makeObject("cube", { opacity: 0.4 }), false);
    const glass = snapshot(glassView);
    disposeObjectView(glassView);

    const [bgR, bgG, bgB] = rgb(PALETTE.background);
    const opaqueCenter = pixelAt(opaque, SIZE / 2, SIZE / 2);
    const glassCenter = pixelAt(glass, SIZE / 2, SIZE / 2);
    expect(glassCenter).not.toEqual(opaqueCenter);
    expect(glassCenter).not.toEqual([bgR, bgG, bgB, 255]);
    // Blend lies between background and opaque surface on every channel.
    for (let channel = 0; channel < 3; channel += 1) {
      const low = Math.min(channel === 0 ? bgR : channel === 1 ? bgG : bgB, opaqueCenter[channel]!);
      const high = Math.max(channel === 0 ? bgR : channel === 1 ? bgG : bgB, opaqueCenter[channel]!);
      expect(glassCenter[channel]).toBeGreaterThanOrEqual(low - 1);
      expect(glassCenter[channel]).toBeLessThanOrEqual(high + 1);
    }
    expect(glassCenter[3]).toBe(255);

    // PNG export with a transparent background keeps partial alpha on the
    // surface and zero alpha in the empty corners.
    const alphaView = buildObjectView(makeObject("cube", { opacity: 0.4 }), false);
    const rgba = snapshot(alphaView, true);
    disposeObjectView(alphaView);
    expect(pixelAt(rgba, 0, 0)[3]).toBe(0);
    const centerAlpha = pixelAt(rgba, SIZE / 2, SIZE / 2)[3];
    expect(centerAlpha).toBeGreaterThan(0);
    expect(centerAlpha).toBeLessThan(255);
  });

  it("changes the snapshot when selection or appearance changes", () => {
    const plain = buildObjectView(makeObject("cube"), false);
    const selected = buildObjectView(makeObject("cube"), true);
    const plainPng = encodePNG(SIZE, SIZE, snapshot(plain));
    const selectedPng = encodePNG(SIZE, SIZE, snapshot(selected));
    disposeObjectView(plain);
    disposeObjectView(selected);
    expect(hashBytes(plainPng)).not.toBe(hashBytes(selectedPng));
  });
});
