# 日有作為：Cloudflare 版後端（M4，開發中）

Cloudflare Workers＋D1。規則與範圍見 [M4 契約](../docs/spec/M4-Cloudflare版契約草案.md)。

**目前只有第一批**：登入、工作類型、每日紀錄、系統狀態。還沒有工作、排程、月曆與畫面，**不能給朋友使用**；要用請看 [部署說明](../deploy/README.md)。

需要 Node.js 24.2 以上。以下都在 `worker` 資料夾執行。

## 在自己的電腦試跑

不需要 Cloudflare 帳號。

```bash
npm ci
npm run check                       # 型別、格式、全部測試
npm run cloud -- --local add joy    # 建立一個人，會顯示密碼
npm run cloud -- --local dev        # 啟動在 http://127.0.0.1:8787
```

## 部署到 Cloudflare 量測

1. 註冊免費帳號並開啟兩步驟驗證。
2. 執行一個指令：

```bash
npm ci && npm run cloud -- trial
```

過程中會開啟瀏覽器請你登入並按 Allow。第一次使用還會詢問要不要註冊 workers.dev 子網域，請回答 `y` 並取一個名稱。它會公開，不要用真名。

`trial` 會部署並重複常用操作各 100 次，再做 5 次「閒置 2 分鐘後第一次打開」，全程約 15 分鐘。運算時間、回應時間與機房位置存到 `.cloud/remote/measure.txt`。量測帳號結束後自動停用；使用的紀錄放在 1900 年 1 月，結束後刪除。通過條件：異常為「沒有」，運算時間中位數低於 5 毫秒。偶爾超過 10 毫秒是 Cloudflare 容許的。

其他指令執行 `npm run cloud` 查看。

## 要保管的檔案

`.cloud/remote/` 不進 Git，**請另外備份**：

- `secret.json`：伺服器金鑰。遺失後所有人的密碼都要重設；外流時要立刻更換。
- `people.json`：代碼與資料庫編號的對照。

## 開發時要知道的

- **資料庫規則**寫在 `migrations/`。已經部署的檔案不要修改，要改就新增下一個檔案，並更新 `src/app.ts` 的 `LATEST_MIGRATION`。
- **寫入前的檢查只用來說明原因**。是否真的寫入，要由 `WHERE` 的版本條件、觸發器或約束決定，因為讀取與寫入之間別人可能已經改了資料。
- **登入檢查與讀寫在同一趟完成**（`src/session-db.ts`）。API 只能透過 `c.get('db')` 的 `read()`、`write()` 存取資料，兩者都會核對登入。先只驗證簽章，因此登入剛失效時，格式錯誤的請求會先收到 400 而不是 401，但不會讀到或改到資料。
- **盡量一次來回**。每多一次，使用者就多等一趟到資料庫的時間。
- **新增 API** 要放在 `src/app.ts` 的 `requireLogin` 之後，並加進 `test/auth.test.ts` 的 `PROTECTED` 清單。
- 測試可用 `app.state.writeDelay` 讓並行請求一定交錯。沒有它，拿掉版本檢查測試也可能照樣通過。
