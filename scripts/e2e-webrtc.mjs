import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const BASE_URL = process.env.E2E_BASE_URL || "http://127.0.0.1:8787";
const OUT_DIR = resolve(process.cwd(), ".scratch/e2e");
mkdirSync(OUT_DIR, { recursive: true });

// 產生一張最小合法 120x90 PNG（用瀏覽器 canvas 產生最穩且真實）
async function makePngBuffer(page, color, label) {
  const base64 = await page.evaluate(
    ({ color, label }) => {
      const c = document.createElement("canvas");
      c.width = 120;
      c.height = 90;
      const ctx = c.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 120, 90);
      ctx.fillStyle = "#17130A";
      ctx.fillRect(8, 8, 104, 74);
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "bold 16px sans-serif";
      ctx.fillText(label, 18, 50);
      return c.toDataURL("image/png").split(",")[1];
    },
    { color, label }
  );
  return Buffer.from(base64, "base64");
}

function attachCollectors(page, tag, errors, externalRequests) {
  const baseOrigin = new URL(BASE_URL).origin;
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`[${tag} console.error] ${msg.text()}`);
  });
  page.on("pageerror", (err) => {
    errors.push(`[${tag} pageerror] ${err.message}`);
  });
  page.on("request", (req) => {
    const u = req.url();
    if (u.startsWith("http://") || u.startsWith("https://")) {
      if (new URL(u).origin !== baseOrigin) {
        externalRequests.push(`[${tag}] ${u}`);
      }
    }
  });
}

async function checkLayout(page) {
  return page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
  }));
}

async function main() {
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  const errors = [];
  const externalRequests = [];
  const report = { baseUrl: BASE_URL, checks: {}, layouts: {}, errors, externalRequests };

  try {
    // 1. 檢查安全標頭
    const healthRes = await fetch(`${BASE_URL}/api/health`);
    const appRes = await fetch(`${BASE_URL}/app`);
    report.checks.headers = {
      healthStatus: healthRes.status,
      csp: appRes.headers.get("content-security-policy"),
      xFrameOptions: appRes.headers.get("x-frame-options"),
      xContentTypeOptions: appRes.headers.get("x-content-type-options"),
      referrerPolicy: appRes.headers.get("referrer-policy"),
      cacheControl: appRes.headers.get("cache-control"),
    };

    // 2. 官網首頁（桌面 + 手機）
    const homeCtxD = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const homeD = await homeCtxD.newPage();
    attachCollectors(homeD, "home-desktop", errors, externalRequests);
    await homeD.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    report.layouts.homeDesktop = await checkLayout(homeD);
    report.checks.homeCtaHref = await homeD.locator(".hero .cta a.btn").getAttribute("href");
    await homeD.screenshot({ path: resolve(OUT_DIR, "home-desktop.png"), fullPage: false });
    await homeCtxD.close();

    const homeCtxM = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const homeM = await homeCtxM.newPage();
    attachCollectors(homeM, "home-phone", errors, externalRequests);
    await homeM.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    report.layouts.homePhone = await checkLayout(homeM);
    await homeM.screenshot({ path: resolve(OUT_DIR, "home-phone.png"), fullPage: false });
    await homeCtxM.close();

    // 3. 雙分頁真實 WebRTC P2P 實測
    const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const desktopPage = await desktopCtx.newPage();
    const phonePage = await phoneCtx.newPage();
    attachCollectors(desktopPage, "app-desktop", errors, externalRequests);
    attachCollectors(phonePage, "app-phone", errors, externalRequests);

    await desktopPage.goto(`${BASE_URL}/app`, { waitUntil: "networkidle" });
    await desktopPage.waitForSelector(".pair [data-qr] svg");
    const roomCode = (await desktopPage.locator(".pair [data-code]").textContent()).trim();
    report.checks.roomCodeFormat = /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/.test(roomCode);
    report.layouts.appIdleDesktop = await checkLayout(desktopPage);
    await desktopPage.screenshot({ path: resolve(OUT_DIR, "app-idle-desktop.png") });

    // 手機掃碼（開啟 /app#<roomCode>）
    await phonePage.goto(`${BASE_URL}/app#${roomCode}`, { waitUntil: "networkidle" });
    report.checks.hashClearedAfterJoin = (await phonePage.evaluate(() => location.hash)) === "";

    // 等待雙方建立 WebRTC P2P DataChannel 並進入 linked 狀態
    await Promise.all([
      desktopPage.waitForFunction(() => document.body.dataset.state === "linked", { timeout: 15000 }),
      phonePage.waitForFunction(() => document.body.dataset.state === "linked", { timeout: 15000 }),
    ]);
    report.checks.webrtcConnected = true;
    report.checks.desktopPeerCount = (await desktopPage.locator("[data-peer-count]").textContent()).trim();
    report.checks.phonePeerCount = (await phonePage.locator("[data-peer-count]").textContent()).trim();

    // 電腦 -> 手機 文字傳輸
    const msgFromDesktop = "訂位代號 6QX9PL，晚上七點兩位靠窗";
    await desktopPage.fill("[data-composer] textarea", msgFromDesktop);
    await desktopPage.click("[data-composer] .send");
    await phonePage.waitForFunction(
      (txt) => document.body.innerText.includes(txt),
      msgFromDesktop,
      { timeout: 10000 }
    );
    await desktopPage.waitForFunction(
      () => document.querySelector(".it--me .it-ok")?.textContent === "已送達",
      { timeout: 10000 }
    );
    report.checks.desktopToPhoneText = true;

    // 手機 -> 電腦 連結傳輸
    const linkFromPhone = "https://github.com/BolasLien/clipboard-share";
    await phonePage.fill("[data-composer] textarea", linkFromPhone);
    await phonePage.click("[data-composer] .send");
    await desktopPage.waitForSelector(".it--you a.it-link", { timeout: 10000 });
    const linkHref = await desktopPage.locator(".it--you a.it-link").getAttribute("href");
    report.checks.phoneToDesktopLink = linkHref === linkFromPhone;

    // 手機 -> 電腦 圖片傳輸
    const pngPhone = await makePngBuffer(phonePage, "#FFC400", "PHONE");
    await phonePage.setInputFiles('[data-composer] input[type="file"]', {
      name: "phone-photo.png",
      mimeType: "image/png",
      buffer: pngPhone,
    });
    await desktopPage.waitForSelector(".it--you.it--image img", { timeout: 15000 });
    const desktopImgW = await desktopPage.evaluate(async () => {
      const img = document.querySelector(".it--you.it--image img");
      if (!img.complete) await new Promise((r) => img.addEventListener("load", r, { once: true }));
      return img.naturalWidth;
    });
    report.checks.phoneToDesktopImage = desktopImgW === 120;

    // 電腦 -> 手機 圖片傳輸
    const pngDesktop = await makePngBuffer(desktopPage, "#2F55FF", "DESKTOP");
    await desktopPage.setInputFiles('[data-composer] input[type="file"]', {
      name: "desktop-shot.png",
      mimeType: "image/png",
      buffer: pngDesktop,
    });
    await phonePage.waitForSelector(".it--you.it--image img", { timeout: 15000 });
    const phoneImgW = await phonePage.evaluate(async () => {
      const img = document.querySelector(".it--you.it--image img");
      if (!img.complete) await new Promise((r) => img.addEventListener("load", r, { once: true }));
      return img.naturalWidth;
    });
    report.checks.desktopToPhoneImage = phoneImgW === 120;

    // 測試拒絕 SVG 檔案
    const beforeCount = await desktopPage.locator("[data-feed] li").count();
    await desktopPage.setInputFiles('[data-composer] input[type="file"]', {
      name: "evil.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    });
    await desktopPage.waitForTimeout(300);
    const afterCount = await desktopPage.locator("[data-feed] li").count();
    report.checks.svgRejected = beforeCount === afterCount;

    report.layouts.appLinkedDesktop = await checkLayout(desktopPage);
    report.layouts.appLinkedPhone = await checkLayout(phonePage);
    await desktopPage.screenshot({ path: resolve(OUT_DIR, "app-linked-desktop.png") });
    await phonePage.screenshot({ path: resolve(OUT_DIR, "app-linked-phone.png") });

    // 開啟裝置選單確認無破版
    await desktopPage.click("[data-menubtn]");
    await desktopPage.waitForSelector("[data-menu]:not([hidden])");
    report.layouts.appMenuDesktop = await checkLayout(desktopPage);

    await desktopCtx.close();
    await phoneCtx.close();

    // 4. 連不上提示（模擬防火牆阻擋所有 ICE 連線）
    const failCtx1 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const failCtx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const failP1 = await failCtx1.newPage();
    const failP2 = await failCtx2.newPage();

    // 透過 WebSocket.prototype.send 丟棄 ICE 候選，模擬企業防火牆擋掉 P2P
    const dropIceInit = () => {
      const origSend = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === "string") {
          try {
            const parsed = JSON.parse(data);
            if (parsed.type === "ice") return;
          } catch {}
        }
        return origSend.call(this, data);
      };
    };
    await failP1.addInitScript(dropIceInit);
    await failP2.addInitScript(dropIceInit);

    await failP1.goto(`${BASE_URL}/app`, { waitUntil: "networkidle" });
    const failCode = (await failP1.locator(".pair [data-code]").textContent()).trim();
    await failP2.goto(`${BASE_URL}/app#${failCode}`, { waitUntil: "networkidle" });

    await failP1.waitForFunction(() => document.body.dataset.state === "failed", { timeout: 20000 });
    const failHeading = (await failP1.locator(".fail h1").textContent()).trim();
    report.checks.failedWifiPrompt = failHeading === "請切到同一個 Wi-Fi";
    report.layouts.appFailedDesktop = await checkLayout(failP1);
    await failP1.screenshot({ path: resolve(OUT_DIR, "app-failed-desktop.png") });

    await failCtx1.close();
    await failCtx2.close();
  } finally {
    await browser.close();
  }

  writeFileSync(resolve(OUT_DIR, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  const allLayoutsOk = Object.values(report.layouts).every((l) => !l.hasHorizontalOverflow);
  const allChecksOk =
    report.checks.roomCodeFormat &&
    report.checks.hashClearedAfterJoin &&
    report.checks.webrtcConnected &&
    report.checks.desktopToPhoneText &&
    report.checks.phoneToDesktopLink &&
    report.checks.phoneToDesktopImage &&
    report.checks.desktopToPhoneImage &&
    report.checks.svgRejected &&
    report.checks.failedWifiPrompt &&
    report.externalRequests.length === 0 &&
    report.errors.length === 0 &&
    allLayoutsOk;

  if (!allChecksOk) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
