// ScanChat /app 主程式：本地 QR、15 分鐘房間倒數、安全 DOM 渲染、WebRTC P2P 傳送流與統一輸入列
import {
  formatBytes,
  isSafeHttpUrl,
  validateImageBuffer,
} from "./protocol.js";
import { createCopiedImageMemory } from "./copied-image.js";
import { createQrSvgElement } from "./qr.js";
import {
  formatRoomCode,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
} from "./room.js";
import { RtcMeshClient } from "./rtc-mesh.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const ROOM_TTL_MS = 15 * 60 * 1000;
const SOON_THRESHOLD_MS = 2 * 60 * 1000;
const MAX_PEERS_PER_ROOM = 4;

const body = document.body;
const feed = $("[data-feed]");
const toast = $("[data-toast]");
const lightbox = $("[data-lightbox]");

const isPhone = () => matchMedia("(max-width:640px)").matches;
const selfLabel = () => (isPhone() ? "這支手機" : "這台電腦");
const selfDeviceType = () => (isPhone() ? "phone" : "desktop");

let currentRoomCode = "";
let toastTimer = null;
let hasEverLinkedInRoom = false;
let roomExpiresAt = null;
let countdownTimer = null;
let warnedSoon = false;
const objectUrls = new Set();
const itemElementsById = new Map();

function say(message) {
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("on"), 2600);
}

function nowTime() {
  const d = new Date();
  return (
    String(d.getHours()).padStart(2, "0") +
    ":" +
    String(d.getMinutes()).padStart(2, "0")
  );
}

function formatCountdown(ms) {
  const clamped = Math.max(0, Math.min(ROOM_TTL_MS, ms));
  const totalSec = Math.ceil(clamped / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function renderCountdown(ms) {
  const clock = formatCountdown(ms);
  const isSoon = ms > 0 && ms <= SOON_THRESHOLD_MS;
  $$("[data-room-ttl]").forEach((el) => {
    el.textContent = `剩餘 ${clock}`;
    el.classList.toggle("is-soon", isSoon);
  });
  $$("[data-room-ttl-time]").forEach((el) => {
    el.textContent = clock;
    el.classList.toggle("is-soon", isSoon);
  });
}

function stopCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = null;
  roomExpiresAt = null;
  warnedSoon = false;
}

function resetCountdownPlaceholder() {
  stopCountdown();
  renderCountdown(ROOM_TTL_MS);
}

function tickCountdown() {
  if (!roomExpiresAt) return;
  const remaining = roomExpiresAt - Date.now();
  if (remaining <= 0) {
    renderCountdown(0);
    handleRoomExpired("每個房間有效時間為 15 分鐘，目前已自動關閉。如需繼續互傳，請開啟新房間。");
    return;
  }
  renderCountdown(remaining);
  if (remaining <= SOON_THRESHOLD_MS && !warnedSoon) {
    warnedSoon = true;
    say("這個房間剩不到 2 分鐘，到期後會自動關閉");
  }
}

function startCountdown(expiresAt) {
  stopCountdown();
  roomExpiresAt = expiresAt;
  warnedSoon = false;
  tickCountdown();
  if (roomExpiresAt) {
    countdownTimer = setInterval(tickCountdown, 1000);
  }
}

function handleRoomExpired(reason) {
  stopCountdown();
  hasEverLinkedInRoom = false;
  closeMenu();
  if (lightbox?.open) lightbox.close();
  mesh.disconnect({ silent: true });
  clearFeed();
  const reasonEl = $("[data-expired-reason]");
  if (reasonEl && reason) {
    reasonEl.textContent = reason;
  }
  setState("expired");
}

function createIconSvg(paths) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", paths);
  svg.appendChild(path);
  return svg;
}

const ICONS = {
  copy: "M8 8V4h12v12h-4M4 8h12v12H4z",
  open: "M13 5h6v6M19 5l-9 9M10 6H5v13h13v-5",
  save: "M12 4v11M7 11l5 5 5-5M5 20h14",
};

function setState(next) {
  body.dataset.state = next;
  $$("[data-view]").forEach((v) => {
    v.hidden = !v.dataset.view.split(" ").includes(next);
  });
}

function getPairingUrl(roomCode) {
  return `${location.origin}/app#${roomCode}`;
}

function renderRoomQrAndCode(roomCode) {
  currentRoomCode = roomCode;
  $$("[data-code]").forEach((el) => {
    el.textContent = roomCode;
  });
  const url = getPairingUrl(roomCode);
  $$("[data-qr]").forEach((el) => {
    const quiet = Number(el.dataset.qr ?? 2);
    el.replaceChildren(createQrSvgElement(url, { quiet }));
  });
}

function clearFeed() {
  for (const url of objectUrls) {
    URL.revokeObjectURL(url);
  }
  objectUrls.clear();
  itemElementsById.clear();
  feed.replaceChildren();
  body.classList.remove("has-items");
}

function updatePeerUi(openPeers) {
  const total = openPeers.length + 1;
  const countEl = $("[data-peer-count]");
  if (countEl) {
    countEl.textContent = `${total} 台已連線`;
  }
  const capEl = $("[data-peer-cap]");
  if (capEl) {
    capEl.textContent = `${total} / ${MAX_PEERS_PER_ROOM} 台`;
  }

  $$("[data-me]").forEach((el) => {
    el.textContent = selfLabel();
  });

  const otherSummary =
    openPeers.length === 1
      ? openPeers[0].deviceLabel
      : openPeers.length > 1
      ? `${openPeers.length} 台裝置`
      : isPhone()
      ? "電腦"
      : "手機";
  $$("[data-you]").forEach((el) => {
    el.textContent = otherSummary;
  });

  const list = $("[data-peer-list]");
  if (list) {
    list.replaceChildren();
    const selfLi = document.createElement("li");
    const selfB = document.createElement("b");
    selfB.textContent = selfLabel();
    const selfEm = document.createElement("em");
    selfEm.textContent = "本機";
    selfLi.append(selfB, selfEm);
    list.appendChild(selfLi);

    for (const p of openPeers) {
      const li = document.createElement("li");
      const b = document.createElement("b");
      b.textContent = p.deviceLabel || (p.deviceType === "phone" ? "手機" : "電腦");
      const em = document.createElement("em");
      em.textContent = "加密直連";
      li.append(b, em);
      list.appendChild(li);
    }
  }
}

function openLightbox(src, name) {
  if (!lightbox) return;
  const lbImg = $("img", lightbox);
  const lbDownload = $("[data-lb-download]", lightbox);
  if (lbImg) {
    lbImg.src = src;
    lbImg.alt = name;
  }
  if (lbDownload) {
    lbDownload.href = src;
    lbDownload.download = name;
  }
  lightbox.showModal();
}

function appendFeedItem(item) {
  const li = document.createElement("li");
  li.className = `it ${item.mine ? "it--me" : "it--you"} it--${item.kind} it--fresh`;

  const article = document.createElement("article");
  article.className = "it-card";

  const main = document.createElement("div");
  main.className = "it-main";

  const acts = document.createElement("span");
  acts.className = "it-acts";

  if (item.kind === "image") {
    const zoomBtn = document.createElement("button");
    zoomBtn.className = "it-img";
    zoomBtn.type = "button";
    zoomBtn.setAttribute("aria-label", `放大檢視 ${item.name}`);
    const img = document.createElement("img");
    img.src = item.src;
    img.alt = item.name;
    if (item.width) img.width = item.width;
    if (item.height) img.height = item.height;
    zoomBtn.appendChild(img);
    zoomBtn.addEventListener("click", () => openLightbox(item.src, item.name));
    main.appendChild(zoomBtn);

    const copyImgBtn = document.createElement("button");
    copyImgBtn.className = "act";
    copyImgBtn.type = "button";
    copyImgBtn.append(
      createIconSvg(ICONS.copy),
      Object.assign(document.createElement("span"), { textContent: "複製圖片" })
    );
    copyImgBtn.addEventListener("click", () =>
      copyImageToClipboard(item.blob, item.name, copyImgBtn)
    );

    const saveLink = document.createElement("a");
    saveLink.className = "act";
    saveLink.href = item.src;
    saveLink.download = item.name;
    saveLink.append(
      createIconSvg(ICONS.save),
      Object.assign(document.createElement("span"), { textContent: "下載" })
    );

    acts.append(copyImgBtn, saveLink);
  } else if (item.kind === "link") {
    const parsedUrl = new URL(item.text);
    const linkEl = document.createElement("a");
    linkEl.className = "it-link";
    linkEl.href = parsedUrl.href;
    linkEl.target = "_blank";
    linkEl.rel = "noopener noreferrer";
    const hostB = document.createElement("b");
    hostB.textContent = parsedUrl.host;
    const pathSpan = document.createElement("span");
    pathSpan.textContent = parsedUrl.pathname + parsedUrl.search + parsedUrl.hash || "/";
    linkEl.append(hostB, pathSpan);
    main.appendChild(linkEl);

    const copyBtn = document.createElement("button");
    copyBtn.className = "act";
    copyBtn.type = "button";
    copyBtn.append(
      createIconSvg(ICONS.copy),
      Object.assign(document.createElement("span"), { textContent: "複製" })
    );
    copyBtn.addEventListener("click", () => copyTextToClipboard(item.text, copyBtn));

    const openLink = document.createElement("a");
    openLink.className = "act";
    openLink.href = parsedUrl.href;
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    openLink.append(
      createIconSvg(ICONS.open),
      Object.assign(document.createElement("span"), { textContent: "開啟" })
    );

    acts.append(copyBtn, openLink);
  } else {
    const p = document.createElement("p");
    p.className = "it-text";
    p.textContent = item.text;
    main.appendChild(p);

    const copyBtn = document.createElement("button");
    copyBtn.className = "act";
    copyBtn.type = "button";
    copyBtn.append(
      createIconSvg(ICONS.copy),
      Object.assign(document.createElement("span"), { textContent: "複製" })
    );
    copyBtn.addEventListener("click", () => copyTextToClipboard(item.text, copyBtn));
    acts.append(copyBtn);
  }

  const footer = document.createElement("footer");
  footer.className = "it-foot";

  const meta = document.createElement("span");
  meta.className = "it-meta";
  const whoB = document.createElement("b");
  whoB.textContent = item.mine ? selfLabel() : item.fromLabel || "另一台";
  const timeEl = document.createElement("time");
  timeEl.textContent = item.time || nowTime();
  meta.append(whoB, document.createTextNode(" "), timeEl);

  if (item.sizeText) {
    const sizeI = document.createElement("i");
    sizeI.textContent = item.sizeText;
    meta.append(document.createTextNode(" "), sizeI);
  }

  if (item.mine) {
    const okEm = document.createElement("em");
    okEm.className = "it-ok";
    okEm.textContent = item.delivered ? "已送達" : "傳送中";
    meta.append(document.createTextNode(" "), okEm);
  }

  footer.append(meta, acts);
  article.append(main, footer);
  li.appendChild(article);
  feed.appendChild(li);
  body.classList.add("has-items");

  if (item.id) {
    itemElementsById.set(item.id, li);
  }

  const sc = $("[data-scroll]") || document.scrollingElement;
  requestAnimationFrame(() => {
    sc.scrollTo({
      top: sc.scrollHeight,
      behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth",
    });
  });

  return li;
}

function markDelivered(id) {
  const li = itemElementsById.get(id);
  if (!li) return;
  const ok = $(".it-ok", li);
  if (ok) ok.textContent = "已送達";
}

async function copyTextToClipboard(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement("textarea");
    t.value = text;
    t.className = "sr";
    document.body.appendChild(t);
    t.select();
    try {
      document.execCommand("copy");
    } catch {}
    t.remove();
  }
  flashButtonDone(btn, "已複製");
  say("已複製到剪貼簿");
}

// 最後一次「複製圖片」的原檔：剪貼簿只收 PNG，同視窗貼回來時改送原檔，避免 JPG 膨脹成大 PNG
const copiedImage = createCopiedImageMemory();

async function copyImageToClipboard(blob, name, btn) {
  try {
    if (!navigator.clipboard || typeof ClipboardItem === "undefined") {
      throw new Error("unsupported");
    }
    let pngBlob = blob;
    if (blob.type !== "image/png") {
      pngBlob = await convertBlobToPng(blob);
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    copiedImage.remember(blob, name);
    flashButtonDone(btn, "已複製");
    say("圖片已複製到剪貼簿");
  } catch {
    say("這個瀏覽器不支援直接複製圖片，請按「下載」");
  }
}

function convertBlobToPng(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext("2d").drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      c.toBlob((out) => (out ? resolve(out) : reject(new Error("encode failed"))), "image/png");
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("decode failed"));
    };
    img.src = url;
  });
}

function flashButtonDone(btn, doneText) {
  const s = btn && $("span", btn);
  if (!s) return;
  const orig = s.textContent;
  s.textContent = doneText;
  btn.classList.add("did");
  setTimeout(() => {
    s.textContent = orig;
    btn.classList.remove("did");
  }, 1400);
}

// 初始化 WebRTC Mesh
const mesh = new RtcMeshClient({
  deviceType: selfDeviceType(),
  deviceLabel: selfLabel(),
  onRoomReady(info) {
    if (info && typeof info.expiresAt === "number") {
      startCountdown(info.expiresAt);
    }
  },
  onConnecting() {
    if (body.dataset.state === "idle") {
      setState("connecting");
    }
  },
  onPeersChanged(openPeers) {
    updatePeerUi(openPeers);
    if (openPeers.length > 0) {
      hasEverLinkedInRoom = true;
      setState("linked");
    } else if (hasEverLinkedInRoom && body.dataset.state === "linked") {
      hasEverLinkedInRoom = false;
      closeMenu();
      say("對方已離線，等待重新配對");
      setState("idle");
    }
  },
  onConnectionFailed(reason) {
    const failEl = $("[data-fail-reason]");
    if (failEl && reason) {
      failEl.textContent =
        "兩台裝置已找到彼此，但目前的網路不允許直接連線。請將兩台接到同一個 Wi-Fi 後再試一次。";
    }
    closeMenu();
    setState("failed");
  },
  onSignalingError(msg) {
    if (body.dataset.state !== "linked" && body.dataset.state !== "expired") {
      say(msg);
    }
  },
  onRoomClosed(kind, message) {
    if (kind === "expired") {
      handleRoomExpired("每個房間有效時間為 15 分鐘，目前已自動關閉。如需繼續互傳，請開啟新房間。");
      return;
    }
    stopCountdown();
    hasEverLinkedInRoom = false;
    closeMenu();
    clearFeed();
    say(message);
    startFreshRoom();
  },
  onError(msg) {
    say(msg);
  },
  onAck(id) {
    markDelivered(id);
  },
  onTextReceived({ id, fromLabel, text }) {
    const kind = isSafeHttpUrl(text) ? "link" : "text";
    appendFeedItem({
      id,
      mine: false,
      fromLabel,
      kind,
      text,
      time: nowTime(),
    });
  },
  onImageReceived({ id, fromLabel, name, size, width, height, blob }) {
    const src = URL.createObjectURL(blob);
    objectUrls.add(src);
    appendFeedItem({
      id,
      mine: false,
      fromLabel,
      kind: "image",
      name,
      src,
      blob,
      width,
      height,
      sizeText: formatBytes(size),
      time: nowTime(),
    });
  },
});

async function joinRoom(roomCode) {
  hasEverLinkedInRoom = false;
  closeMenu();
  resetCountdownPlaceholder();
  renderRoomQrAndCode(roomCode);
  setState("idle");
  await mesh.connect(roomCode);
}

async function startFreshRoom() {
  clearFeed();
  const code = generateRoomCode();
  await joinRoom(code);
}

function closeMenu() {
  const menu = $("[data-menu]");
  if (menu) menu.hidden = true;
  $$("[data-menubtn]").forEach((b) => b.setAttribute("aria-expanded", "false"));
}

// 全域按鈕互動
document.addEventListener("click", (e) => {
  const copyCodeBtn = e.target.closest("[data-copycode]");
  if (copyCodeBtn) {
    copyTextToClipboard(currentRoomCode, copyCodeBtn);
    return;
  }
  const copyLinkBtn = e.target.closest("[data-copylink]");
  if (copyLinkBtn) {
    copyTextToClipboard(getPairingUrl(currentRoomCode), copyLinkBtn);
    return;
  }

  const menuBtn = e.target.closest("[data-menubtn]");
  const menu = $("[data-menu]");
  if (menuBtn && menu) {
    menu.hidden = !menu.hidden;
    $$("[data-menubtn]").forEach((b) =>
      b.setAttribute("aria-expanded", String(!menu.hidden))
    );
    return;
  }
  if (menu && !menu.hidden && !e.target.closest("[data-menu]")) {
    closeMenu();
  }

  if (e.target.closest("[data-rotate]")) {
    mesh.rotateRoom();
    clearFeed();
    startFreshRoom();
    say("已換新房間，舊的 QR Code 已失效");
    return;
  }

  if (e.target.closest("[data-off]")) {
    mesh.disconnect();
    clearFeed();
    startFreshRoom();
    say("已斷線，這次的紀錄已清空");
    return;
  }

  if (e.target.closest("[data-retry]")) {
    setState("connecting");
    mesh.connect(currentRoomCode);
    return;
  }

  if (e.target.closest("[data-home]") || e.target.closest("[data-new-room]")) {
    startFreshRoom();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const m = $("[data-menu]");
    if (m && !m.hidden) {
      closeMenu();
      $("[data-menubtn]")?.focus();
    }
  }
});

if (lightbox) {
  lightbox.addEventListener("click", (e) => {
    if (e.target === lightbox || e.target.closest("[data-lb-close]")) {
      lightbox.close();
    }
  });
}

// 手動輸入房間碼加入
const joinForm = $("[data-join]");
if (joinForm) {
  const input = $("input", joinForm);
  const errEl = $("[data-joinerr]");
  input.addEventListener("input", () => {
    input.value = formatRoomCode(input.value);
    errEl.textContent = "";
  });
  joinForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const clean = normalizeRoomCode(input.value);
    if (!isValidRoomCode(clean)) {
      errEl.textContent = "房間碼是 12 碼（不含 0、1、I、L、O），請再確認一次";
      input.focus();
      return;
    }
    errEl.textContent = "";
    const formatted = formatRoomCode(clean);
    input.value = "";
    clearFeed();
    resetCountdownPlaceholder();
    renderRoomQrAndCode(formatted);
    setState("connecting");
    await mesh.connect(formatted);
  });
}

// 統一輸入列：打字、貼上截圖/文字、拖曳圖片、選相片
const composer = $("[data-composer]");
const textarea = composer && $("textarea", composer);
const fileInput = composer && $('input[type="file"]', composer);

function growTextarea() {
  if (!textarea) return;
  textarea.style.height = "auto";
  textarea.style.height = Math.min(textarea.scrollHeight, 160) + "px";
}

async function handleSendText() {
  const value = textarea.value.trim();
  if (!value) return;
  try {
    const { id } = await mesh.sendText(value);
    const kind = isSafeHttpUrl(value) ? "link" : "text";
    appendFeedItem({
      id,
      mine: true,
      kind,
      text: value,
      time: nowTime(),
    });
    textarea.value = "";
    growTextarea();
  } catch (err) {
    say(err.message || "傳送失敗");
  }
}

async function handleSendFile(file) {
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const check = validateImageBuffer(bytes, file.type);
    if (!check.ok) {
      say(check.reason);
      return;
    }
    const blob = new Blob([bytes], { type: check.mime });
    const src = URL.createObjectURL(blob);
    objectUrls.add(src);

    const dims = await loadImageDimensions(src);
    const { id, name, size } = await mesh.sendImage(file, dims);
    appendFeedItem({
      id,
      mine: true,
      kind: "image",
      name,
      src,
      blob,
      width: dims.width,
      height: dims.height,
      sizeText: formatBytes(size),
      time: nowTime(),
    });
  } catch (err) {
    say(err.message || "圖片傳送失敗");
  }
}

function loadImageDimensions(src) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve({ width: im.naturalWidth, height: im.naturalHeight });
    im.onerror = () => resolve({ width: 0, height: 0 });
    im.src = src;
  });
}

if (composer && textarea && fileInput) {
  composer.addEventListener("submit", (e) => {
    e.preventDefault();
    handleSendText();
  });

  textarea.addEventListener("input", growTextarea);
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !isPhone()) {
      e.preventDefault();
      handleSendText();
    }
  });

  fileInput.addEventListener("change", () => {
    for (const f of fileInput.files || []) {
      handleSendFile(f);
    }
    fileInput.value = "";
  });

  document.addEventListener("paste", (e) => {
    if (body.dataset.state !== "linked") return;
    const files = [...(e.clipboardData?.files || [])];
    const imgFile = files.find((f) => /^image\//.test(f.type));
    if (imgFile) {
      e.preventDefault();
      copiedImage.resolve(imgFile).then(handleSendFile);
      return;
    }
    if (e.target !== textarea && !e.target.closest?.("input,textarea")) {
      const text = e.clipboardData?.getData("text");
      if (text) {
        textarea.value += text;
        textarea.focus();
        growTextarea();
      }
    }
  });

  let dragDepth = 0;
  ["dragenter", "dragover", "dragleave", "drop"].forEach((evt) => {
    document.addEventListener(evt, (e) => {
      if (
        body.dataset.state !== "linked" ||
        ![...(e.dataTransfer?.types || [])].includes("Files")
      ) {
        return;
      }
      e.preventDefault();
      if (evt === "dragenter") dragDepth++;
      if (evt === "dragleave") dragDepth--;
      if (evt === "drop") {
        dragDepth = 0;
        for (const f of e.dataTransfer.files || []) {
          handleSendFile(f);
        }
      }
      body.classList.toggle("dropping", dragDepth > 0);
    });
  });

  const applyPlaceholder = () => {
    textarea.placeholder = isPhone()
      ? "輸入或貼上內容"
      : textarea.dataset.ph || "輸入文字、貼上截圖，或把圖片拖進來";
  };
  applyPlaceholder();
  addEventListener("resize", applyPlaceholder);
}

window.addEventListener("beforeunload", () => {
  stopCountdown();
  mesh.disconnect({ silent: true });
});

// 啟動：檢查網址 #ROOM_CODE，讀完立即從網址列清除以保護隱私
(async function boot() {
  updatePeerUi([]);
  resetCountdownPlaceholder();
  const hashRaw = location.hash.replace(/^#/, "");
  if (hashRaw && isValidRoomCode(hashRaw)) {
    const code = formatRoomCode(hashRaw);
    history.replaceState(null, "", "/app");
    renderRoomQrAndCode(code);
    setState("connecting");
    await mesh.connect(code);
  } else {
    if (hashRaw) history.replaceState(null, "", "/app");
    await startFreshRoom();
  }
})();
