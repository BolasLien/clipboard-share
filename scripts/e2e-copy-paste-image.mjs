// NX-269：重現／驗證「上傳 JPG → 複製圖片 → 同視窗貼上」的檔案大小
// 用法：先 `pnpm dev`，再 `node scripts/e2e-copy-paste-image.mjs`
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const BASE_URL = process.env.E2E_BASE_URL || "http://127.0.0.1:8787";
const OUT_DIR = resolve(process.cwd(), ".scratch/e2e");
mkdirSync(OUT_DIR, { recursive: true });

// 產生一張像照片的 JPG（漸層＋雜訊，PNG 無損壓縮很難壓小）
async function makePhotoLikeJpeg(page) {
  const base64 = await page.evaluate(() => {
    const w = 1600;
    const h = 1200;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, "#6a8caf");
    g.addColorStop(0.5, "#d9c7a1");
    g.addColorStop(1, "#3d5a40");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < data.data.length; i += 4) {
      const n = (rand() - 0.5) * 40;
      data.data[i] += n;
      data.data[i + 1] += n;
      data.data[i + 2] += n;
    }
    ctx.putImageData(data, 0, 0);
    return c.toDataURL("image/jpeg", 0.8).split(",")[1];
  });
  return Buffer.from(base64, "base64");
}

async function lastSentMeta(page) {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll(".it--me.it--image")];
    const li = items.at(-1);
    return {
      count: items.length,
      text: li ? li.innerText.replace(/\s+/g, " ").trim() : "",
    };
  });
}

async function main() {
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  const report = { baseUrl: BASE_URL };
  try {
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const desktop = await desktopCtx.newPage();
    const phone = await phoneCtx.newPage();
    const errors = [];
    for (const [tag, p] of [["desktop", desktop], ["phone", phone]]) {
      p.on("pageerror", (e) => errors.push(`[${tag}] ${e.message}`));
      p.on("console", (m) => m.type() === "error" && errors.push(`[${tag} console] ${m.text()}`));
    }

    await desktop.goto(`${BASE_URL}/app`, { waitUntil: "networkidle" });
    await desktop.waitForSelector(".pair [data-qr] svg");
    const roomCode = (await desktop.locator(".pair [data-code]").textContent()).trim();
    await phone.goto(`${BASE_URL}/app#${roomCode}`, { waitUntil: "networkidle" });
    await Promise.all([
      desktop.waitForFunction(() => document.body.dataset.state === "linked", { timeout: 15000 }),
      phone.waitForFunction(() => document.body.dataset.state === "linked", { timeout: 15000 }),
    ]);

    const jpg = await makePhotoLikeJpeg(desktop);
    writeFileSync(resolve(OUT_DIR, "nx269-source.jpg"), jpg);
    report.sourceJpegBytes = jpg.byteLength;

    // 1. 上傳 JPG
    await desktop.setInputFiles('[data-composer] input[type="file"]', {
      name: "photo.jpg",
      mimeType: "image/jpeg",
      buffer: jpg,
    });
    await desktop.waitForFunction(() => document.querySelectorAll(".it--me.it--image").length === 1);
    report.afterUpload = await lastSentMeta(desktop);

    // 2. 點「複製圖片」
    await desktop.locator(".it--me.it--image .act", { hasText: "複製圖片" }).first().click();
    await desktop.waitForFunction(() => document.querySelector(".it--me.it--image .act.did"));
    report.clipboardContents = await desktop.evaluate(async () => {
      const items = await navigator.clipboard.read();
      const out = [];
      for (const it of items) {
        for (const t of it.types) {
          const b = await it.getType(t);
          out.push({ type: t, bytes: b.size });
        }
      }
      return out;
    });

    // 3. 同視窗貼上（真正的 Cmd/Ctrl+V，走瀏覽器 paste 事件）
    await desktop.locator("body").click({ position: { x: 5, y: 5 } });
    await desktop.keyboard.press("ControlOrMeta+V");
    await desktop.waitForFunction(() => document.querySelectorAll(".it--me.it--image").length === 2, {
      timeout: 10000,
    });
    report.afterPaste = await lastSentMeta(desktop);

    // 4. 對方實際收到的檔案大小與格式
    await phone.waitForFunction(() => document.querySelectorAll(".it--you.it--image").length === 2, {
      timeout: 15000,
    });
    // CSP 擋 fetch(blob:)，改讀畫面上的檔名與大小
    report.phoneReceived = await phone.evaluate(() =>
      [...document.querySelectorAll(".it--you.it--image")].map((li) =>
        li.innerText.replace(/\s+/g, " ").trim()
      )
    );

    // 5. 反向檢查：剪貼簿換成另一張同尺寸的圖，貼上時不能被換回原圖
    await desktop.evaluate(async () => {
      const c = new OffscreenCanvas(1600, 1200);
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#c0392b";
      ctx.fillRect(0, 0, 1600, 1200);
      const png = await c.convertToBlob({ type: "image/png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    });
    await desktop.locator("body").click({ position: { x: 5, y: 5 } });
    await desktop.keyboard.press("ControlOrMeta+V");
    await desktop.waitForFunction(() => document.querySelectorAll(".it--me.it--image").length === 3, {
      timeout: 10000,
    });
    report.afterPasteOther = await lastSentMeta(desktop);

    await desktop.screenshot({ path: resolve(OUT_DIR, "nx269-desktop.png") });
    report.errors = errors;

    const sizeOf = (t) => t.match(/\d+(?:\.\d+)? (?:B|KB|MB)/)?.[0];
    report.checks = {
      pastedSameSizeAsUpload: sizeOf(report.afterPaste.text) === sizeOf(report.afterUpload.text),
      otherImageNotSwapped: sizeOf(report.afterPasteOther.text) !== sizeOf(report.afterUpload.text),
      noErrors: errors.length === 0,
    };
  } finally {
    await browser.close();
  }
  writeFileSync(resolve(OUT_DIR, "nx269-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!Object.values(report.checks || {}).every(Boolean)) {
    console.error("FAIL");
    process.exit(1);
  }
  console.log("PASS");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
