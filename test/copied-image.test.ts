import { describe, expect, it } from "vitest";
import {
  MAX_CHANNEL_DIFF,
  createCopiedImageMemory,
  fingerprintSize,
  isSameImage,
} from "../public/js/copied-image.js";

type Fp = { width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> };

function fp(width: number, height: number, fill: number, len = 16): Fp {
  return { width, height, pixels: new Uint8ClampedArray(len).fill(fill) };
}

// 用 Blob 內容當 key 的假指紋：測試不需要真的解碼圖片
function fakeFingerprints(table: Map<Blob, Fp>) {
  return async (blob: Blob) => {
    const v = table.get(blob);
    if (!v) throw new Error("decode failed");
    return v;
  };
}

describe("copied image fingerprint (NX-269)", () => {
  it("scales the long edge down to 512 and never upsizes", () => {
    expect(fingerprintSize(1600, 1200)).toEqual({ width: 512, height: 384 });
    expect(fingerprintSize(1200, 1600)).toEqual({ width: 384, height: 512 });
    expect(fingerprintSize(100, 50)).toEqual({ width: 100, height: 50 });
    expect(fingerprintSize(10000, 1)).toEqual({ width: 512, height: 1 });
  });

  it("treats identical or rounding-level pixel differences as the same image", () => {
    expect(isSameImage(fp(1600, 1200, 100), fp(1600, 1200, 100))).toBe(true);
    const a = fp(1600, 1200, 100);
    const b = fp(1600, 1200, 100);
    b.pixels[3] = 101;
    expect(isSameImage(a, b)).toBe(true);
  });

  it("rejects different sizes, a visibly changed pixel, or overall drift", () => {
    expect(isSameImage(fp(1600, 1200, 100), fp(1200, 1600, 100))).toBe(false);
    const a = fp(1600, 1200, 100);
    const b = fp(1600, 1200, 100);
    b.pixels[5] = 100 + MAX_CHANNEL_DIFF + 1;
    expect(isSameImage(a, b)).toBe(false);
    expect(isSameImage(fp(1600, 1200, 100), fp(1600, 1200, 105))).toBe(false);
    expect(isSameImage(fp(1, 1, 0, 4), fp(1, 1, 0, 8))).toBe(false);
    expect(isSameImage(null, fp(1, 1, 0))).toBe(false);
  });
});

describe("createCopiedImageMemory (NX-269)", () => {
  const jpg = new Blob([new Uint8Array(263 * 1024)], { type: "image/jpeg" });
  const pastedPng = new File([new Uint8Array(1800 * 1024)], "image.png", { type: "image/png" });
  const otherPng = new File([new Uint8Array(1800 * 1024)], "image.png", { type: "image/png" });

  it("swaps a pasted PNG back to the copied JPG when the pixels match", async () => {
    const table = new Map<Blob, Fp>([
      [jpg, fp(1600, 1200, 80)],
      [pastedPng, fp(1600, 1200, 80)],
    ]);
    const mem = createCopiedImageMemory({ fingerprint: fakeFingerprints(table) });
    mem.remember(jpg, "photo.jpg"); // 不 await：模擬複製後立刻貼上
    const out = await mem.resolve(pastedPng);
    expect(out).not.toBe(pastedPng);
    expect(out.name).toBe("photo.jpg");
    expect(out.type).toBe("image/jpeg");
    expect(out.size).toBe(jpg.size);
  });

  it("keeps the pasted file when it is a different image", async () => {
    const table = new Map<Blob, Fp>([
      [jpg, fp(1600, 1200, 80)],
      [otherPng, fp(1600, 1200, 200)],
    ]);
    const mem = createCopiedImageMemory({ fingerprint: fakeFingerprints(table) });
    await mem.remember(jpg, "photo.jpg");
    expect(await mem.resolve(otherPng)).toBe(otherPng);
  });

  it("keeps the pasted file when nothing was copied, after forget, or decoding fails", async () => {
    const table = new Map<Blob, Fp>([[jpg, fp(1600, 1200, 80)]]);
    const mem = createCopiedImageMemory({ fingerprint: fakeFingerprints(table) });
    expect(await mem.resolve(pastedPng)).toBe(pastedPng);

    await mem.remember(jpg, "photo.jpg");
    expect(await mem.resolve(pastedPng)).toBe(pastedPng); // pastedPng 解碼失敗

    table.set(pastedPng, fp(1600, 1200, 80));
    mem.forget();
    expect(await mem.resolve(pastedPng)).toBe(pastedPng);
  });

  it("keeps the pasted file when the original is not smaller (e.g. a transparent PNG)", async () => {
    const bigPng = new Blob([new Uint8Array(2000 * 1024)], { type: "image/png" });
    const table = new Map<Blob, Fp>([
      [bigPng, fp(800, 600, 0)],
      [pastedPng, fp(800, 600, 0)],
    ]);
    const mem = createCopiedImageMemory({ fingerprint: fakeFingerprints(table) });
    await mem.remember(bigPng, "logo.png");
    expect(await mem.resolve(pastedPng)).toBe(pastedPng);
  });
});
