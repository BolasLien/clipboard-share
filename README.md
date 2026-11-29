# ScanChat

> 原名 Clipboard Share。線上網址：[https://scanchat.bolaslien.com](https://scanchat.bolaslien.com)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**掃描 QR Code，兩台裝置直接互傳。**

打開網頁、手機掃碼連線，就能像聊天視窗一樣互傳文字、連結和照片，收到直接複製或下載。免安裝、免登入、不留紀錄。

## 三個步驟開始使用

不用註冊帳號，也不用下載 App。

1. **打開網頁**：自動產生臨時 QR Code 與房間碼。
2. **掃描 QR Code**：用另一台裝置相機掃碼加入，iPhone、Android、電腦都能用。
3. **互傳並立即複製**：傳送文字、連結或照片，畫面會清楚標示哪台裝置發出，收到直接按複製或下載。

## 你的內容不會存放在伺服器上

兩台裝置完成配對後直接建立加密連線，傳送內容不經過雲端存檔。

- **兩台裝置間加密直傳**：傳送的文字、連結與圖片只在兩台裝置之間加密直傳，不會存放在伺服器上。
- **每個房間有效 15 分鐘**：聊天室會即時顯示剩餘倒數，到期自動失效。
- **關掉分頁就清空紀錄**：關掉網頁分頁即清空本次傳送紀錄，不保留任何雲端歷史。

## 主要功能

- **文字一鍵複製**：保留原本換行，點一下「複製」直接進剪貼簿。
- **連結直接開啟**：自動辨識網址格式，點一下就能在新分頁開啟。
- **圖片放大預覽與下載**：照片或單據可先放大看清楚細節，再下載或複製。
- **截圖直接貼上傳送**：支援貼上截圖或拖曳圖片進視窗，不用先另存檔案。

## 什麼情況選哪一個

| 情境 | ScanChat | LINE 傳給自己 | AirDrop |
|---|---|---|---|
| 最適合 | 一段文字、一條連結、幾張圖 | 想留著以後查 | 大檔案、整批相片 |
| 準備方式 | 打開網頁 | 兩邊登入同一個帳號 | Apple 內建，部分 Android 也能互傳 |
| Android 到 Mac | 可以 | 可以 | 看手機型號 |
| 借來的電腦 | 開分頁，用完關掉 | 要登入自己的 LINE | 要是 Mac，還要開放接收 |
| 內容走哪裡 | 兩台直接連 | LINE 的伺服器 | 兩台直接連 |
| 用完之後 | 關掉就沒了 | 留在聊天室 | 存成檔案 |

## 使用前須知

- **15 分鐘自動關閉**：到期後自動失效，需要繼續使用請開新房間。
- **單一房間最多 4 台裝置**：超過上限時請開新房間。
- **兩台裝置都要開著網頁**：其中一台關掉分頁，點對點連線就會中斷。
- **部分網路可能限制連線**：公司或公共 Wi-Fi 可能限制裝置互連，請換同一個 Wi-Fi 或開手機熱點再試。
- **僅支援文字與圖片**：圖片單張上限 10 MB，影片或其他大檔案請使用雲端硬碟。
- **收到後需手動點擊複製**：網頁不會在背景自動改寫你的剪貼簿，收到後請點擊「複製」。

## 網站結構

- **`/`（介紹頁）**：可以在頁面上先試傳看看（本頁示意，不連網），也有三個步驟、隱私說明，以及跟 LINE 傳給自己、AirDrop 的使用比較。
- **`/app`（開始使用）**：打開就產生臨時 QR Code 與房間碼；連線後像聊天視窗一樣互傳，下方輸入列可以打字、貼上截圖、拖曳圖片或選手機相片。

## 技術架構

- **Frontend**：原生 HTML / CSS / ES Modules（無重型框架），本地打包 `qrcode-generator` 產生像素 SVG QR Code。
- **Signaling**：Cloudflare Workers + Durable Objects（WebSocket Hibernation API），僅負責房間配對與 SDP/ICE 交換：
  - 房間碼以 `crypto.getRandomValues` 產生（12 碼無混淆字元，約 58.9 bits 熵），置於 URL `#` fragment，開啟後即清除；Signaling URL 僅使用房間碼的 SHA-256 雜湊。
  - SDP 交換附帶 `HMAC-SHA256(roomCode, dtlsFingerprint)` 驗證，防止惡意 Signaling 中間人竄改。
  - 房間 15 分鐘過期自動清理、單房上限 4 台裝置、per-IP / per-peer 速率限制、嚴格訊息白名單與同源 WebSocket 驗證。
- **點對點傳輸**：純 WebRTC DataChannel（僅使用 STUN，不設 TURN 中繼），圖片採雙端 Magic Bytes 驗證（允許 PNG / JPG / WebP / GIF / AVIF，上限 10 MB，16 KB 分片傳輸）。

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

完整 ADA CASA v2.1.1（55 條）逐條自評與 OWASP 審查報告見 [docs/security/security-review.md](docs/security/security-review.md)。

## 舊版 Python 本機腳本

原本的 v1 macOS 本機零依賴 Python 腳本已封存於 [legacy/server.py](legacy/server.py)。

## 授權條款

本專案採用 [MIT License](LICENSE)。
