# 日有作為：Cloudflare 版（M4，開發中）

Cloudflare Workers＋D1。規則與範圍見 [M4 契約](../docs/spec/M4-Cloudflare版契約草案.md)。

程式已全部完成，**正式環境驗收通過前先不要給朋友使用**，進度見 [驗收案例](../docs/qa/M4-驗收案例.md)。

需要 Node.js 24.2 以上。以下都在 `worker` 資料夾執行。

## 日常操作

朋友使用時，你的電腦不必開著。以下指令只有你要管理時才需要。

| 要做什麼                                             | 指令                                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------- |
| 新增一個人                                           | `npm run cloud -- add amy`，把顯示的網址、代碼、密碼傳給對方      |
| 忘記密碼、密碼外流（記得密碼的人可以自己在設定頁改） | `npm run cloud -- password amy`                                   |
| 停用                                                 | `npm run cloud -- disable amy`，資料保留                          |
| 看有哪些人、最近備份                                 | `npm run cloud -- list`                                           |
| **備份所有人**                                       | `npm run cloud -- backup`，建議每週一次                           |
| 還原                                                 | `npm run cloud -- restore amy .cloud/remote/backups/amy/檔名.sql` |
| 匯入新年度假日                                       | CSV 放到 `data/holidays`，執行 `npm run cloud -- holidays`        |
| 更新程式                                             | `npm run cloud -- deploy`，會先備份                               |

最多 10 個資料庫，量測用的 `trial` 也算一個，因此最多 9 個人。

### 把這台電腦舊系統的資料搬過去

```bash
(cd .. && docker compose up -d)       # 啟動舊資料庫
npm run cloud -- add joy              # 已經有帳號就跳過
npm run cloud -- import joy
```

只能搬到沒有資料的帳號。會核對筆數與每天的時數，不符就全部退回。舊系統的資料不會改變，搬完後兩邊不同步。

### 在哪裡看資料

- **自己的資料**：打開網址登入。
- **備份檔**：`worker/.cloud/remote/backups/`，每人保留最近 30 份。
- **資料庫內容與用量**：[Cloudflare 後台](https://dash.cloudflare.com)的 D1，每個人一個 `worklog-<代碼>`。[Metrics 頁籤](https://developers.cloudflare.com/d1/observability/metrics-analytics/)可以看讀寫列數。**不要在後台直接改資料**，會繞過版本檢查。

## 在自己的電腦試跑

不需要 Cloudflare 帳號。

```bash
(cd ../frontend && npm ci)          # 部署時會一併建置畫面
npm ci
npm run check                       # 型別、格式、全部測試
npm run cloud -- --local add joy    # 建立一個人，會顯示密碼
npm run cloud -- --local dev        # 啟動在 http://localhost:8787
```

## 演練備份與還原

`npm run cloud -- rehearse` 會部署目前的程式，再用量測資料庫走一次備份、刪除、還原，並確認有問題的備份會被拒絕、資料不變。不碰任何人的資料。

## 部署到 Cloudflare 量測

1. 註冊免費帳號並開啟兩步驟驗證。
2. 執行一個指令：

```bash
npm ci && npm run cloud -- trial
```

過程中會開啟瀏覽器請你登入並按 Allow。第一次使用還會詢問要不要註冊 workers.dev 子網域，請回答 `y` 並取一個名稱。它會公開，不要用真名。

`trial` 會部署並重複常用操作，包含 366 天的排程，以及一個月 400 筆排程、370 筆紀錄的月曆，再做 6 次「閒置 2 分鐘後第一次打開」，全程估計 20 多分鐘。寫入量不小，同一天不要跑超過兩次。運算時間、回應時間與機房位置存到 `.cloud/remote/measure.txt`。量測帳號結束後自動停用；使用 1900 年的日期與自製的假日資料，不是官方日曆；工作與紀錄結束後刪除。通過條件：異常為「沒有」，運算時間中位數低於 5 毫秒。偶爾超過 10 毫秒是 Cloudflare 容許的。

其他指令執行 `npm run cloud` 查看。

## 要保管的檔案

`.cloud/remote/` 不進 Git，**請另外備份**：

- `secret.json`：伺服器金鑰。遺失後所有人的密碼都要重設；外流時要立刻更換。
- `people.json`：代碼與資料庫編號的對照。
- `backups/`：每個人的備份，內容沒有加密。

## 開發時要知道的

- **資料庫規則**寫在 `migrations/`。已經部署的檔案不要修改，要改就新增下一個檔案，並更新 `src/app.ts` 的 `LATEST_MIGRATION`。
- **寫入前的檢查只用來說明原因**。是否真的寫入，要由 `WHERE` 的版本條件、觸發器或約束決定，因為讀取與寫入之間別人可能已經改了資料。
- **登入檢查與讀寫在同一趟完成**（`src/session-db.ts`）。API 只能透過 `c.get('db')` 的 `read()`、`write()` 存取資料，兩者都會核對登入。先只驗證簽章，因此登入剛失效時，格式錯誤的請求會先收到 400 而不是 401，但不會讀到或改到資料。
- **先讀取再計算的寫入**，第一步要在 `batch_guard` 重新確認讀到的條件，不符就整批退回；最後清空 `batch_guard`。
- **盡量一次來回**。每多一次，使用者就多等一趟到資料庫的時間。
- **新增 API** 要放在 `src/app.ts` 的 `requireLogin` 之後，並加進 `test/auth.test.ts` 的 `PROTECTED` 與「失效後」兩份清單。
- **畫面**沿用 `../frontend`，兩個版本共用。`scripts/build-site.mjs` 加上登入頁（`site/`）與「沒登入就到登入頁」的一行程式。畫面檔案任何人都能下載，不含資料；資料一律由 API 檢查登入。
- 登入頁有嚴格的 CSP，不能使用外部檔案或行內程式。
- **備份不使用 `wrangler d1 export`**：實測它會把內容中的 `\n` 兩個字元變成換行。
- `src/holiday-csv.ts` 只在自己的電腦與測試使用，不會部署。
- 測試可用 `app.state.writeDelay` 讓並行請求一定交錯。沒有它，拿掉版本檢查測試也可能照樣通過。
