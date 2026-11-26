# Clipboard Share v2 資安審查報告

- **審查日期**：2026-11-26
- **審查對象**：`BolasLien/clipboard-share` v2（官網 `/` + 純網頁 WebRTC P2P 傳送匣 `/app` + Cloudflare Workers / Durable Objects Signaling）
- **ADA CASA 規格版本**：Version 2.1.1（2026-06-03，共 55 條，7 章）
- **OWASP 審查依據**：OWASP secure-agent-playbook（`web-security-review`、`api-security-review`、`secrets-scan`、`sca-audit`）
- **適用範圍**：全套（含 Cloudflare Workers Signaling API / WebSocket 與純網頁前端）

## 結論摘要

| 項目 | 結果 |
| --- | --- |
| CASA 55 條自評 | **31 條符合**、**0 條不符合**、**24 條不適用** |
| CRITICAL 發現 | **0** |
| HIGH 發現 | **0** |
| MEDIUM 發現 | **0** |
| LOW / INFO 發現 | **2**（1 LOW + 1 INFO，已合併開立 Nextline Backlog 票 `NX-268` 追蹤） |
| 上線前資安關卡 | **通過（可以上線，無 CRITICAL / HIGH 阻擋項）** |

---

## A. ADA CASA v2.1.1 逐條自評（AL1）

> 判定標準：依 `CASA Test Guide.md` AL1 段落對應程式碼與實測證據判定 `符合` / `不符合` / `不適用`。

### 第 1 章 Authentication（8 條）

| 條目 | 說明摘要 | 判定 | 證據 / 理由 | 等級 |
| --- | --- | --- | --- | --- |
| 1.1.1 | 驗證抗暴力破解 | 不適用 | 本應用無帳號密碼登入系統。臨時房間碼另採 58.9 bits 熵＋IP 限流＋15 分鐘過期防護（`src/worker/signaling-room.ts:10-14`）。 | - |
| 1.1.2 | 系統產生一次性碼須安全隨機且短期過期 | 符合 | 房間碼以 `crypto.getRandomValues` rejection sampling 產生（`public/js/room.js:5-19`），Durable Object 設 15 分鐘 TTL 自動過期清理（`src/worker/signaling-room.ts:9,89-99,243-253`）。 | - |
| 1.1.3 | 密碼抗離線攻擊儲存 | 不適用 | 無帳號與密碼儲存。 | - |
| 1.2.1 | 公開介面無預設憑證 | 符合 | 全專案無預設帳號、無管理員介面或靜態登入憑證（`src/worker/index.ts:12-104`）。 | - |
| 1.3.1 | OOB 驗證碼短期過期 | 不適用 | 無 SMS / Email OOB 驗證碼流程。 | - |
| 1.3.2 | OOB 驗證碼僅使用一次 | 不適用 | 無 OOB 驗證碼流程。 | - |
| 1.3.3 | OOB 驗證碼安全隨機 | 不適用 | 無 OOB 驗證碼流程。 | - |
| 1.3.4 | OOB 驗證碼抗暴力破解 | 不適用 | 無 OOB 驗證碼流程。 | - |

### 第 2 章 Session Management（9 條）

| 條目 | 說明摘要 | 判定 | 證據 / 理由 | 等級 |
| --- | --- | --- | --- | --- |
| 2.1.1 | URL 參數不得揭露憑證／Session Token | 符合 | 配對房間碼置於 URL fragment `#`（不送至 HTTP 伺服器或 Referer），讀取後立即以 `history.replaceState` 清除（`public/js/app.js:463-471`）；Signaling URL 僅使用房間碼的 SHA-256 雜湊值（`public/js/room.js:44-49`）。 | - |
| 2.2.1 | 登出或過期須使伺服器端狀態失效 | 符合 | 使用者點「換新房間」發送 `rotate` 使 DO 標記 `revoked: true` 並關閉所有連線，後續以舊碼連線回傳 `410 Gone`（`src/worker/signaling-room.ts:72-78,187-205`，`test/worker.test.ts:165-172`）；房間 15 分鐘自動過期。 | - |
| 2.2.2 | 改密碼時終止其他 Session | 不適用 | 無帳號與密碼系統。 | - |
| 2.2.3 | 不可撤銷無狀態 Token 須 24 小時內過期 | 不適用 | 無使用無狀態驗證 Token（JWT 等）。 | - |
| 2.3.1 | Cookie Session 設 Secure | 不適用 | 不使用任何 Cookie。 | - |
| 2.3.2 | Cookie Session 設 HttpOnly | 不適用 | 不使用任何 Cookie。 | - |
| 2.3.3 | 優先使用 Session Token 而非靜態 API Key | 不適用 | 無帳號驗證與靜態 API Key。 | - |
| 2.3.4 | 無狀態 Session Token 防竄改與重放 | 不適用 | 無使用無狀態 Session Token。 | - |
| 2.4.1 | 敏感帳號變更須二次驗證 | 不適用 | 無帳號與敏感帳戶設定介面。 | - |

### 第 3 章 Access Control（9 條）

| 條目 | 說明摘要 | 判定 | 證據 / 理由 | 等級 |
| --- | --- | --- | --- | --- |
| 3.1.1 | 可信服務層強制最小權限存取控制 | 符合 | Signaling 伺服器僅接受 `hello`/`offer`/`answer`/`ice`/`ping`/`rotate` 白名單型別與欄位，拒絕未知型別與剪貼簿內容（`src/worker/security.ts:92-219`，`test/worker.test.ts:144-147`）。 | - |
| 3.1.2 | 使用者不得竄改存取控制屬性 | 符合 | `peerId` 由伺服器端 CSPRNG 產生並寫入 WebSocket attachment，轉發訊息時強制覆寫 `from: sender.peerId`（`src/worker/signaling-room.ts:27-31,105-115,217-232`）。 | - |
| 3.1.3 | 存取控制發生例外時安全失敗 | 符合 | 格式檢查、Origin 驗證、SDP HMAC 驗證失敗皆預設拒絕並關閉/回傳錯誤（`src/worker/index.ts:38-67`，`public/js/rtc-mesh.js:322-350`）。 | - |
| 3.1.4 | 敏感資源防護 IDOR | 符合 | 每個房間以 64-hex SHA-256 雜湊路由至獨立 Durable Object 實例，無法存取或列舉其他房間（`src/worker/index.ts:69`，`public/js/room.js:44-49`）。 | - |
| 3.1.5 | Anti-CSRF / Anti-Automation 防護 | 符合 | WebSocket Upgrade 強制檢查同源 `Origin` 防 CSWSH（`src/worker/security.ts:75-85`，`test/worker.test.ts:73-81`），並具 IP 連線與 per-peer 訊息速率限制（`src/worker/signaling-room.ts:44-52,62-70,152-160`）。 | - |
| 3.1.6 | 停用目錄瀏覽 | 符合 | Cloudflare Workers Static Assets 預設停用目錄列舉，未知路徑回傳 404（`src/worker/index.ts:78-104`）。 | - |
| 3.2.1 | 僅使用安全 OAuth 2.0 流程 | 不適用 | 無 OAuth 整合。 | - |
| 3.2.2 | OAuth 驗證 `redirect_uri` 與 `state` | 不適用 | 無 OAuth 整合。 | - |
| 3.3.1 | 管理介面強制 MFA | 不適用 | 無管理員介面。 | - |

### 第 4 章 Communications（4 條）

| 條目 | 說明摘要 | 判定 | 證據 / 理由 | 等級 |
| --- | --- | --- | --- | --- |
| 4.1.1 | 強制 TLS 1.2+ 與安全加密套件 | 符合 | 正式環境由 Cloudflare Edge 強制 HTTPS/WSS TLS 1.2+，HTTPS 回應自動設定 HSTS（`src/worker/security.ts:55-60`）；點對點內容由 WebRTC DataChannel 強制 DTLS 加密（`public/js/rtc-mesh.js:244-247`）。 | - |
| 4.1.2 | 使用受信任 TLS 憑證 | 符合 | 正式環境使用 Cloudflare 受信任邊緣憑證，Worker 無對外自簽憑證連線。 | - |
| 4.1.3 | 無弱加密演算法影響機密性或完整性 | 符合 | 全專案採用 Web Crypto `SHA-256`、`HMAC-SHA256`、`crypto.getRandomValues` 與 WebRTC DTLS（`public/js/room.js:5-85`），無弱演算法或 `Math.random()` 用於安全用途。 | - |
| 4.1.4 | 加密模組安全失敗、防 Padding Oracle | 符合 | SDP HMAC 驗證採常數時間比對且失敗直接拒連（`public/js/room.js:75-85`），無自寫加解密 padding 邏輯。 | - |

### 第 5 章 Data Validation and Sanitization（11 條）

| 條目 | 說明摘要 | 判定 | 證據 / 理由 | 等級 |
| --- | --- | --- | --- | --- |
| 5.1.1 | 防護 HTTP Parameter Pollution | 符合 | API/WS 端點不解析 query string 參數，僅驗證單一路徑參數 `roomId`（`src/worker/index.ts:60-68`）。 | - |
| 5.1.2 | 防護 Open Redirect | 符合 | 伺服器端無任何重導向；前端連結卡片僅允許 `http:` / `https:` 協定並加 `rel="noopener noreferrer"`（`public/js/protocol.js:23-31`，`public/js/app.js:228-235`）。 | - |
| 5.1.3 | 避免 `eval()` 等動態程式碼執行 | 符合 | 靜態掃描 0 處 `eval()` / `new Function()`，且 CSP `script-src 'self'` 禁止動態執行（`src/worker/security.ts:27-38`）。 | - |
| 5.1.4 | 防護 Template Injection | 符合 | 無伺服器端或客戶端模板引擎渲染使用者輸入。 | - |
| 5.1.5 | 防護 SSRF | 符合 | Worker 不依據使用者輸入發起外部 `fetch()`（`src/worker/index.ts`）。 | - |
| 5.1.6 | 防護 XPath / XML Injection | 符合 | 不處理 XML / XPath。 | - |
| 5.1.7 | 輸出編碼防護 Reflected / Stored / DOM XSS | 符合 | 前端渲染全部使用 `textContent` 與 DOM API，0 處 `innerHTML` 拼接使用者內容（`public/js/app.js:186-277`），並強制嚴格 CSP 無 `unsafe-inline`（`src/worker/security.ts:27-38`）。 | - |
| 5.1.8 | 防護資料庫注入（SQLi / NoSQLi） | 符合 | 無 SQL/NoSQL 查詢，僅使用 Durable Object KV 固定鍵 `"room"`（`src/worker/signaling-room.ts:72,94`）。 | - |
| 5.1.9 | 防護 OS Command Injection | 符合 | 執行於 Cloudflare Workers V8 Isolate 無 OS shell；舊版 `legacy/server.py` 僅收存封存、不部署。 | - |
| 5.1.10 | 防護 LFI / RFI | 符合 | 靜態檔案僅透過 `env.ASSETS.fetch` 提供，無動態檔案路徑包含（`src/worker/index.ts:86-104`）。 | - |
| 5.2.1 | 安全處理不受信任檔案上傳 | 符合 | 圖片採嚴格 MIME allowlist（`png/jpeg/webp/gif/avif`）、雙端 Magic Bytes 驗證、10 MB 上限與檔名淨化，明確拒絕 `image/svg+xml` 與 HTML（`public/js/protocol.js:9-108`、`test/protocol.test.ts:62-71`、E2E `svgRejected: true`）。 | - |

### 第 6 章 Configuration（7 條）

| 條目 | 說明摘要 | 判定 | 證據 / 理由 | 等級 |
| --- | --- | --- | --- | --- |
| 6.1.1 | 元件無已知可利用漏洞 | 符合 | `pnpm audit` 掃描全部 214 個相依套件結果為 0 critical / 0 high / 0 moderate / 0 low（`.scratch/sca-audit.json`）。 | - |
| 6.2.1 | 正式環境停用 Debug 模式 | 符合 | 無 debug 模式或 stack trace 回傳，錯誤回應僅含固定錯誤碼與簡短訊息（`src/worker/index.ts`、`src/worker/signaling-room.ts`）。 | - |
| 6.3.1 | 不得僅以 Origin 標頭做驗證或存取控制 | 符合 | `Origin` 僅用於防範跨站 WebSocket 劫持（CSWSH）；房間存取由高熵房間碼雜湊與 SDP DTLS fingerprint HMAC 保護（`public/js/room.js:44-85`、`public/js/rtc-mesh.js:322-350`）。 | - |
| 6.4.1 | 防護 Subdomain Takeover | 不適用 | 本階段未部署正式網域，將於第 4 步部署時確認無懸掛 DNS。 | - |
| 6.5.1 | 不記錄憑證或付款資料 | 符合 | Signaling 伺服器不記錄房間碼、SDP、剪貼簿內容或憑證，且無付款功能（`src/worker/signaling-room.ts`）。 | - |
| 6.6.1 | 登出時安全清除瀏覽器儲存 | 符合 | 全專案不使用 `localStorage`/`sessionStorage`/`IndexedDB`；斷線或換房時清空 DOM 紀錄並呼叫 `URL.revokeObjectURL`（`public/js/app.js:128-135`）。 | - |
| 6.7.1 | 安全儲存伺服器端密鑰 | 符合 | 無任何伺服器端密鑰或憑證，`gitleaks` 掃描全 repo 與 11 個 commits 為 0 洩漏。 | - |

### 第 7 章 Webhook Security（7 條）

| 條目 | 說明摘要 | 判定 | 證據 / 理由 | 等級 |
| --- | --- | --- | --- | --- |
| 7.1.1 – 7.3.2 | Webhook 傳輸、簽章、重放與 SSRF 防護（共 7 條） | 不適用 | 本應用不提供也不消費任何 Webhook。 | - |

---

## B. OWASP Secure Agent Playbook 審查

### 1. Web Security Review（OWASP Top 10:2021）

| 類別 | 狀態 | 觀察與控制措施 |
| --- | --- | --- |
| A01 Broken Access Control | Pass | 同源 WS 檢查、房間雜湊隔離、伺服器端指派 `peerId`、房間容量上限（4 台）與 `rotate` 立即作廢。 |
| A02 Cryptographic Failures | Pass | CSPRNG 房間碼、SHA-256 路由雜湊、HMAC-SHA256 SDP Fingerprint 驗證（防惡意 Signaling MITM）、WebRTC DTLS、HSTS。 |
| A03 Injection | Pass | 0 `innerHTML` 使用者拼接、0 `eval()`、嚴格 CSP（無 `unsafe-inline`）、JSON schema 嚴格白名單、`http:`/`https:` 連結過濾。 |
| A04 Insecure Design | Pass | 純 P2P 無 TURN、Signaling 不接收也不儲存任何剪貼簿內容、無雲端持久化、連不上時明確提示切換同 Wi-Fi。 |
| A05 Security Misconfiguration | Pass | 完整安全標頭（CSP、X-Frame-Options: DENY、nosniff、Referrer-Policy: no-referrer、Permissions-Policy、COOP/CORP、no-store）。 |
| A06 Vulnerable Components | Pass (INFO) | `pnpm audit` 0 漏洞；記錄 INFO-01 定期維護相依套件。 |
| A07 Identification & Auth Failures | Pass | 無帳號密碼；臨時房間碼具 58.9 bits 熵＋15 分鐘過期＋限流。 |
| A08 Software & Data Integrity Failures | Pass | 本地打包 `qrcode-generator`（0 外部 CDN/API 請求）、SDP Fingerprint HMAC 驗證、圖片 Magic Bytes 雙端驗證。 |
| A09 Security Logging & Monitoring | Pass | `wrangler.jsonc` 啟用 Workers Logs & Traces，且不記錄剪貼簿內容或房間碼。 |
| A10 SSRF | Pass | Worker 不發起任何使用者可控的對外請求。 |

### 2. API Security Review（OWASP API Security Top 10:2023）

- **API 清單**：
  - `GET /api/health`（公開健康檢查）
  - `GET /ws/room/:roomId`（WebSocket Signaling Upgrade，需同源 `Origin` 與 64-hex `roomId`）
- **評估結果**：API1–API3、API5–API10 皆無弱點；API4（Unrestricted Resource Consumption）已有 DO 內 per-IP 連線限流、per-peer 訊息限流、16 KB 訊息上限與 4 人上限，另記 **LOW-01** 建議正式上線時於 Cloudflare Edge 加設全域 Rate Limiting。

### 3. Secrets Scan（`secrets-scan`）

- **工具**：`gitleaks detect --source=. --report-format=json`
- **結果**：掃描 11 commits（~65.55 KB），**0 筆密鑰洩漏**。`.gitignore` 已涵蓋 `.env`、`.dev.vars`、`.wrangler/`、`.scratch/`。

### 4. SCA Audit（`sca-audit`）

- **工具**：`pnpm audit --json`
- **生態系與相依數**：Node.js（`package.json` + `pnpm-lock.yaml`），共 214 個相依套件（1 runtime 依賴 `qrcode-generator@1.5.2`，其餘為 devDependencies）。
- **結果**：**0 Critical / 0 High / 0 Moderate / 0 Low / 0 Info**。

---

## C. 發現明細（Findings）

### [LOW-01] 跨房間分散式 WebSocket 連線尚未設定邊緣層全域 Rate Limiting

- **嚴重度**：LOW（Confidence: HIGH）
- **對應分類**：OWASP API4:2023 Unrestricted Resource Consumption
- **位置**：`src/worker/signaling-room.ts:44-70`、`src/worker/index.ts:38-75`
- **說明**：目前 per-IP 連線限流實作於單一 `SignalingRoom` Durable Object 記憶體內，可有效阻擋對單一房間的暴力連線；但若攻擊者以單一 IP 大量隨機產生不同 `roomId` 建立數千個空房，將分散至不同 DO 實例。
- **建議修復**：於第 4 步部署至 Cloudflare 時，在 Cloudflare WAF / Workers Rate Limiting binding 對 `/ws/room/*` 加上全域 per-IP 速率限制（例如每分鐘 60 次 Upgrade）。
- **追蹤**：已開立 Nextline Backlog 票 `NX-268`。

### [INFO-01] 定期更新 `qrcode-generator` 與開發相依套件

- **嚴重度**：INFO（Confidence: HIGH）
- **對應分類**：OWASP A06:2021 Vulnerable and Outdated Components
- **位置**：`package.json`
- **說明**：目前所有相依套件皆為 0 CVE，但 `qrcode-generator` 為 `1.5.2`（有 `2.0.4`），建議上線後納入定期 `pnpm audit` 與版本更新檢視。
- **追蹤**：與 LOW-01 合併追蹤於 Nextline Backlog 票 `NX-268`。
