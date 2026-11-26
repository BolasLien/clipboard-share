// ScanChat 官網首屏互動示意（純本機前端示意，不連網）
import { createQrSvgElement } from "./js/qr.js";

const qrSlot = document.querySelector("[data-demo-qr]");
if (qrSlot) {
  qrSlot.replaceChildren(
    createQrSvgElement("https://scanchat.bolaslien.com/app", {
      quiet: 1,
      label: "配對示意用 QR Code",
    })
  );
}

const form = document.getElementById("tryForm");
const input = document.getElementById("tryInput");
const feed = document.getElementById("demoFeed");

if (form && input && feed) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;

    const prev = feed.querySelector(".bub--fresh");
    if (prev) prev.classList.remove("bub--fresh");

    const li = document.createElement("li");
    li.className = "bub bub--me bub--fresh";

    const box = document.createElement("div");
    box.className = "bub-box";
    box.textContent = text;

    const meta = document.createElement("span");
    meta.className = "bub-meta";
    meta.textContent = "剛剛・示意傳送完成";

    li.append(box, meta);
    feed.append(li);

    while (feed.children.length > 3) {
      feed.firstElementChild.remove();
    }
  });
}
