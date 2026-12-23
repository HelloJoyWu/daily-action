# M2 API 與交易契約草案：每日工作紀錄

狀態：PO 已於 2026-12-23 同意開工；2026-12-23 本機功能驗收通過（範圍見 [M2 本機驗收紀錄](../qa/M2-本機驗收-2026-12-23.md)）。契約日期：2026-12-22。

> 工作選填、未關聯紀錄的統計與月曆紀錄摘要，以 [CR-2026-12-23-01](CR-2026-12-23-01-月曆紀錄提示與工作選填.md) 為準。

## PO 決策（2026-12-22 確認）

決策來源：本專案對話。M2-D1、M2-D4 為 PO 明確回覆（「小數1位」「不能填」）；M2-D2、M2-D3 為 SA 提案，PO 於 2026-12-23 逐條被詢問後明確回覆「確認」。

| ID | 對應 | 決策 |
|---|---|---|
| M2-D1 | A5 | 工時精度為小數 1 位，最小 0.1 小時。 |
| M2-D2 | A6 | 紀錄日期不必落在排程日期內。 |
| M2-D3 | A8 | 工作內容必填。 |
| M2-D4 | 新增 | 紀錄日期不得晚於台灣今日；今天與過去可填。 |

沿用的既有規則：

- 已完成的工作仍可新增與修改紀錄（`日有作為_V1.1_最終SA規格修正交接.md:50`）。
- 排程增減、完成、重新開啟都不改動紀錄（PO-14）。
- 同工作同日可多筆；單日總時數上限 24 小時；已刪除工作不計入（同文件 `:97`）。

原始 V1.1 規格未取得，依 M1-D1 以重建範圍為基線。端點、DTO、鎖定與錯誤碼為 SA 提案。

## 範圍

包含：紀錄的新增、修改、刪除、依日期查詢、依工作查詢、單日上限、填寫畫面。
不包含：整合月曆、跨日統計報表（M3）；登入與多使用者。

## 共通規則

- 前綴、錯誤格式、UUID、分頁、時間戳記、未知欄位處理沿用 M1 契約。
- `durationHours`：JSON 數字，0.1～24，最多小數 1 位；`0.25`、`"1.5"`、`0`、`24.1` 均回 400，不自行四捨五入。
- 時數加總以 0.1 小時為單位的整數或資料庫 DECIMAL 計算，不用浮點數累加。
- `content`：去除前後空白後保存，不可為空，最多 16000 個 Unicode 碼點（TEXT 欄位 65535 bytes 的安全範圍）；保留中間換行。
- `date`：有效的 `YYYY-MM-DD`，不早於 `1000-01-01`，不晚於台灣今日。

DailyRecord 回應：`{id,workId,date,durationHours,content,version,createdAt,updatedAt}`。

## 端點

| 方法／路徑 | 輸入 | 結果 |
|---|---|---|
| GET /daily-records | date | 200，單日檢視 |
| GET /works/:id/daily-records | page,pageSize | 200，該工作的紀錄 |
| POST /daily-records | workId,date,durationHours,content | 201 |
| PATCH /daily-records/:id | version 及至少一個欄位 | 200 |
| DELETE /daily-records/:id | JSON `{version}` | 204 |

### 單日檢視

`{date,totalHours,remainingHours,items,plannedWorks}`

- items 為該日未刪除工作的全部紀錄，每筆附 `work: {id,title,status,workTypeId}`；依 createdAt、id 升序。單日上限使筆數不超過 240，因此不分頁。
- totalHours 為 items 的時數總和，remainingHours = 24 − totalHours。
- plannedWorks 為該日有 ACTIVE 排程的未刪除工作 `{id,title,status,workTypeId}`，供畫面優先列出，不限制可填的工作。
- 所有內容來自同一個讀取快照。未來日期可以查詢，items 必為空。

### 依工作查詢

`{items,page,pageSize,total,totalHours}`；依 date 降序、createdAt 降序、id 升序。totalHours 為該工作全部紀錄的總和，不限本頁。工作不存在或已刪除回 404。

### 新增與修改

- PATCH 可修改 workId、date、durationHours、content；未提供代表不變，不接受 null。內容完全相同時不增加 version。
- 目標工作必須存在且未刪除，狀態不限。
- 修改後的單日總時數不含該筆原本的時數；換日期時檢查新日期。
- 所屬工作已刪除的紀錄，一般讀取、修改、刪除一律回 404。
- 新增或修改紀錄不增加 Work 的 version，也不改動排程。

### 刪除

永久刪除，沒有復原功能；畫面須先確認。資料表沒有軟刪除欄位。

## 資料庫變更

以一支新 migration 完成，不修改既有 migration：

- `daily_record.duration_hour` 由 DECIMAL(4,2) 改為 DECIMAL(3,1)，保留 0 < 值 ≤ 24 的約束。執行前檢查是否有小數 2 位的既有資料；有則停止並列出，不自動捨入。
- `daily_record` 新增 `version INT UNSIGNED NOT NULL DEFAULT 1`。
- 新增 `work_day(date DATE PRIMARY KEY)`，只作為單日上限的鎖，不存總時數；以既有紀錄的日期回填。

## 單日上限的交易設計

以一般查詢加總再寫入會有競態。實測（雲端 MariaDB 10.11.14，SQL 模擬）：8 個請求同時各寫 8 小時，不加鎖時單日最高 56 小時；鎖住日期列後最高 24.0。

1. 主交易開始前，以獨立交易 `INSERT IGNORE` 建立目標日期的 `work_day` 列。若在主交易內建立，並行搬移日期時會死鎖（實測 960 次中 25 次；改為事先建立後 1920 次為 0 次）。
2. 主交易依固定順序鎖定：紀錄列（PATCH／DELETE，FOR UPDATE）→ 相關工作（LOCK IN SHARE MODE，依 id 升序，並確認未刪除）→ 相關日期的 `work_day` 列（FOR UPDATE，依日期升序，PATCH 換日期時含新舊兩天）。
3. 鎖齊之前不得有一般讀取，避免沿用舊快照（同 M1 評審 R3）。
4. 鎖定後取一次時鐘判斷台灣今日，再加總、檢查上限、寫入。
5. 任何失敗整筆 rollback；死鎖或鎖逾時回 503 TRANSACTION_RETRY_REQUIRED。

刪除工作時對 Work 取得排他鎖，會與第 2 步互斥，因此不會有紀錄寫入已刪除的工作。DELETE 紀錄只會減少總時數，不需鎖日期。

## 錯誤碼

| HTTP | code | 條件 |
|---|---|---|
| 400 | VALIDATION_ERROR | 格式、型別、精度、範圍、未知欄位 |
| 404 | DAILY_RECORD_NOT_FOUND | 紀錄不存在，或所屬工作已刪除 |
| 404 | WORK_NOT_FOUND | 目標工作不存在或已刪除 |
| 409 | VERSION_CONFLICT | 版本過期；details.currentVersion |
| 422 | FUTURE_DATE_NOT_ALLOWED | 日期晚於台灣今日；details.today |
| 422 | DAILY_HOURS_EXCEEDED | 超過單日 24 小時；details `{date,recordedHours,remainingHours}`，不含本筆 |
| 503 | TRANSACTION_RETRY_REQUIRED | 死鎖或鎖逾時且已 rollback |

檢核順序：輸入格式 → 紀錄存在 → version → 工作存在 → 未來日期 → 單日上限 → 寫入。未來日期只在新增或變更日期時檢查。

## 畫面

- 主選單新增「每日紀錄」，預設今天；可切到前一天、後一天或指定日期，不能切到明天以後。
- 上方顯示當日已填與剩餘時數；下方列出紀錄，可直接修改或刪除。
- 新增時先列出當日有排程的工作，也可以選其他工作，包含已完成的。
- 工作內容頁顯示該工作的紀錄與累計時數，並與原始預估天數分開呈現，不換算。
- 超過上限時保留輸入，說明當天還剩幾小時。

## SA 預設（PO 於 2026-12-23 列出後回覆「開始」）

1. 刪除紀錄是永久刪除，刪除前會確認。
2. 過去日期沒有補填期限。
3. 紀錄可以改到別的工作或別的日期。
