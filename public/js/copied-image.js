// 「複製圖片」的原圖記憶（NX-269）
//
// 瀏覽器的非同步剪貼簿 API 只保證支援 image/png，所以 JPG/WebP 複製時會轉成 PNG；
// 照片轉成無損 PNG 會膨脹數倍。貼上時瀏覽器又會重新編碼 PNG，位元組對不起來，
// 只能用解碼後的像素判斷「貼進來的是不是剛剛複製的那張」，是的話改送原檔。

// 縮到長邊這個像素數再比對，避免大圖在手機上吃太多記憶體
export const FINGERPRINT_MAX_EDGE = 512;
// 單一色版允許的最大差（吸收色彩管理、縮放的捨入誤差）
export const MAX_CHANNEL_DIFF = 8;
// 所有色版的平均差上限
export const MAX_MEAN_DIFF = 1.5;

export function fingerprintSize(width, height, maxEdge = FINGERPRINT_MAX_EDGE) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * 兩張圖的指紋是否同一張圖。
 * 指紋：{ width, height, pixels }，width/height 為原始尺寸，pixels 為縮圖後的 RGBA。
 */
export function isSameImage(a, b) {
  if (!a || !b) return false;
  if (a.width !== b.width || a.height !== b.height) return false;
  if (!a.pixels || !b.pixels || a.pixels.length !== b.pixels.length || a.pixels.length === 0) {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < a.pixels.length; i++) {
    const d = Math.abs(a.pixels[i] - b.pixels[i]);
    if (d > MAX_CHANNEL_DIFF) return false;
    sum += d;
  }
  return sum / a.pixels.length <= MAX_MEAN_DIFF;
}

export async function computeImageFingerprint(blob) {
  const bmp = await createImageBitmap(blob);
  try {
    const size = fingerprintSize(bmp.width, bmp.height);
    const canvas =
      typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(size.width, size.height)
        : Object.assign(document.createElement("canvas"), size);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, size.width, size.height);
    return {
      width: bmp.width,
      height: bmp.height,
      pixels: ctx.getImageData(0, 0, size.width, size.height).data,
    };
  } finally {
    bmp.close();
  }
}

/**
 * 記住最後一次「複製圖片」的原檔；貼上時判斷要不要換回原檔。
 * fingerprint 可注入，方便測試。
 */
export function createCopiedImageMemory({ fingerprint = computeImageFingerprint } = {}) {
  // 存 Promise：複製後馬上貼上時，等指紋算完再比對
  let pending = null;

  return {
    remember(blob, name) {
      const entry = fingerprint(blob).then(
        (fp) => ({ blob, name, fp }),
        () => null
      );
      pending = entry;
      return entry.then(() => undefined);
    },

    forget() {
      pending = null;
    },

    /**
     * 貼上的圖如果就是剛剛複製的那張，回傳原檔（File）；否則回傳貼上的檔案本身。
     * 原檔比貼上的檔案還大時（例如原圖本來就是 PNG），沿用貼上的檔案。
     */
    async resolve(pastedFile) {
      const last = pending && (await pending);
      if (!last || !pastedFile) return pastedFile;
      if (last.blob.size >= pastedFile.size) return pastedFile;
      let fp;
      try {
        fp = await fingerprint(pastedFile);
      } catch {
        return pastedFile;
      }
      if (!isSameImage(last.fp, fp)) return pastedFile;
      return new File([last.blob], last.name || pastedFile.name, { type: last.blob.type });
    },
  };
}
