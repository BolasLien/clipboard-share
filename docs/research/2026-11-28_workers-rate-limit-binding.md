# Workers Rate Limiting binding 在正式站沒擋下請求（NX-277）

## 發生什麼

- `0731277` 上線後，`env.WS_UPGRADE_LIMITER`（60 次／60 秒，key 是 `ws-upgrade:<CF-Connecting-IP>`）在正式站 SIN 機房、同一個 IPv6 位址、23 秒內 300 次 WebSocket Upgrade 全部回 101，`limit()` 沒拋錯（NX-268 comment 1177，`.scratch/prod-tail-summary.json`）。
- 同一份程式在 `wrangler dev` 與 vitest 剛好在第 61 次回 429（`.scratch/rl-probe.txt`：60 次 101、5 次 429）。

## 最可能的根因

1. **正式站的 binding 本來就是「大概」的限制，不是精準計數**（官方文件寫明）。
   - "Rate limits are approximate and apply separately in each Cloudflare location."
   - "Counts are eventually consistent: each check uses a local count, and updates reach other running instances in the background."
   - "Requests can exceed your configured limit before those updates arrive."
   - 要精準限制，文件指向 Durable Objects。
   - 來源：https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ （頁面 2026-11-12 更新）
2. **本機模擬器是精準計數，所以本機測試給了錯誤的信心**（看原始碼確認）。
   - miniflare `5.20261123.1-beta` 的 `dist/src/workers/ratelimit/ratelimit-object.worker.js` 用單一 Durable Object＋SQLite 存每個 key 的計數，`count >= limit` 就回 `success: false`。所有請求都進同一個計數器，所以剛好第 61 次被擋。
   - 正式站則是每個執行中的 instance 先看自己手上的快取計數，再在背景同步；Cloudflare 2024 發表文提到底層是 memcached（原文措辭未逐字核對，https://blog.cloudflare.com/workers-production-safety）。
3. **我們的測試方式剛好放大了這個落差**（推論，**未驗證**）。
   - 每一次 Upgrade 都是新的 TCP／TLS 連線、送進 SIN 這種大型機房，很可能分散到很多台機器與 isolate，每個都還沒收到別人的計數就放行。
   - 第三方實測（Classmethod，2026-05-22）：設 10 次／60 秒，單一 IP 10 秒內打 100 次，只有「幾次」回 `success: false`，實際放行約每分鐘數十到上百次。方向一致，但我們是 0/300，比它更極端。來源：https://dev.classmethod.jp/en/articles/cloudflare-rate-limit-experiments/

## 已排除與還沒排除的

- 已排除：binding 沒綁上或拋錯（deploy 輸出有 `env.WS_UPGRADE_LIMITER (60 requests/60s) Rate Limit`，tail 0 筆 exception）。
- 已排除：key 每次不同（程式用固定 IP 字串，tail 顯示 241 筆都是同一個 IP）。
- **未驗證**：Free 方案是否其實不扣計數。官方文件、GA 公告（https://developers.cloudflare.com/changelog/2025-09-19-ratelimit-workers-ga/）都沒寫方案限制，也沒寫不支援 Free。
- **未驗證**：WebSocket Upgrade 是否有不同行為。官方文件完全沒提 WebSocket；`limit()` 在回 101 之前就呼叫，理論上跟一般請求一樣。
- 兩則 Discord 社群討論（answeroverflow 1362366558302900305、1361238103754276946）讀取時被 429 擋下，沒看到內容。

## 未來專案怎麼選

| 情境 | 用什麼 | 原因 |
|---|---|---|
| 依 IP 擋濫用、要真的擋得住 | WAF Rate Limiting rule | 在進 Worker 前就擋，不耗 Workers／DO 額度；Free 方案 1 條、10 秒窗口（NX-268 已用這條） |
| 依帳號／API key 做「大致上」的降速、超過一些沒關係 | Workers Rate Limiting binding | 很快、免費，但允許超量，不能當安全邊界或配額 |
| 要精準計數（配額、計費、必須第 N+1 次一定擋） | Durable Object（每個 key 一個 DO） | 單一實例序列化處理；代價是每次多一個 DO 請求 |

- 不要拿 `wrangler dev`／vitest 的 429 當作 binding 在正式站有效的證據：本機是精準計數，正式站不是。
- binding 的 key 不建議用 IP（官方文件 best practice），用帳號或 API key。
