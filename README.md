# ScanChat

> 原名 Clipboard Share。線上網址：[https://scanchat.ltzuen.workers.dev](https://scanchat.ltzuen.workers.dev)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

掃一下，就過去了。掃碼即開的跨裝置點對點聊天傳送窗（WebRTC P2P），免安裝、免登入、不存雲端。

電腦打開網頁，手機掃一下 QR Code，文字、連結與圖片就在兩台裝置之間直接傳送；伺服器只負責一次性的配對牽線，不接收、不經過、也不儲存任何剪貼簿內容。

## 產品結構

- **`/`（產品介紹官網）**：C 像素視覺風格、首屏互動試傳舞台、三步說明、隱私架構對話圖、與 LINE / AirDrop 的比較表。
- **`/app`（專屬傳送匣應用）**：
  - 未連線時聚焦中央配對卡（純前端本地產生 SVG QR Code，不呼叫外部 QR API，附 12 碼高熵房間碼與一鍵複製連結）。
  - 手機掃碼或輸入房間碼後，自動建立 WebRTC P2P DataChannel（DTLS 加密），QR Code 收進頂部狀態列（顯示連線台數，可點開加裝置、換新房間或全部斷線）。
  - 單一即時傳送流（文字一鍵複製、連結自動辨識可開啟、圖片縮圖預覽／大圖 Lightbox／複製／下載）＋ 下方統一輸入列（打字、`Cmd+V` 貼文字或截圖、拖曳圖片、手機選相片）。
  - 遇企業或公共 Wi-Fi 防火牆阻擋 P2P 時，顯示「請切到同一個 Wi-Fi」引導畫面。

## 技術架構

- **Frontend**：原生 HTML / CSS / ES Modules（無重型框架），本地打包 `qrcode-generator` 產生像素 SVG QR Code。
- **Signaling**：Cloudflare Workers + Durable Objects（WebSocket Hibernation API），僅負責房間配對與 SDP/ICE 交換：
  - 房間碼以 `crypto.getRandomValues` 產生（12 碼無混淆字元，約 58.9 bits 熵），置於 URL `#` fragment，開啟後即清除；Signaling URL 僅使用房間碼的 SHA-256 雜湊。
  - SDP 交換附帶 `HMAC-SHA256(roomCode, dtlsFingerprint)` 驗證，防止惡意 Signaling 中間人竄改。
  - 房間 15 分鐘過期自動清理、單房上限 4 台裝置、per-IP / per-peer 速率限制、嚴格訊息白名單與同源 WebSocket 驗證。
- **P2P 傳輸**：純 WebRTC DataChannel（僅使用 STUN，不設 TURN 中繼），圖片採雙端 Magic Bytes 驗證（允許 PNG / JPG / WebP / GIF / AVIF，上限 10 MB，16 KB 分片傳輸）。

## 本機開發與測試

```bash
# 安裝依賴
pnpm install

# 產生本地 QR vendor module
pnpm run build:vendor

# 型別檢查與 Worker / 協定自動化測試
pnpm run typecheck
pnpm test

# 啟動本機 Wrangler 開發伺服器（http://127.0.0.1:8787）
pnpm run dev

# 執行 Playwright 雙分頁 WebRTC P2P 端到端實測（需先啟動 dev server）
pnpm run e2e
```

## 資安自評

完整 ADA CASA v2.1.1（55 條）逐條自評與 OWASP 審查報告見 [docs/security/2026-11-26_security-review.md](docs/security/2026-11-26_security-review.md)。

## 舊版 Python 本機腳本

原本的 v1 macOS 本機零依賴 Python 腳本已封存於 [legacy/server.py](legacy/server.py)。

## 授權條款

本專案採用 [MIT License](LICENSE)。
