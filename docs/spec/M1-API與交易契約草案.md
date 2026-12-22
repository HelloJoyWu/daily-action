# M1 API 與交易契約草案

狀態：SA 草案；PO 已於 2026-12-22 確認下列三項決策，技術評審已完成並納入本文件，見 `../qa/M1-契約技術評審.md`。後端 API 已實作，操作畫面已完成並通過本機驗收。日期：2026-12-22。

## PO 決策（2026-12-22 確認）

決策來源：本專案對話中，PO 回覆「1 接受重建基線、2 可以、3 保留起始日前的」。

| ID | 決策 |
|---|---|
| M1-D1 | 接受以本次重建的契約範圍作為 V1.1 基線，不再以取得原始規格書為開工前提。 |
| M1-D2 | 已完成的工作仍可修改基本資料，但禁止修改排程。 |
| M1-D3 | 重新自動排程時，保留起始日之前的有效日期，只替換起始日當天及之後的日期。 |

## 依據與適用範圍

- 已確認產品規則：`M1-產品規則確認.md:7`。
- DEC-01～04、API 方向、狀態與 QA 要求：`日有作為_V1.1_最終SA規格修正交接.md:7`、`:53`、`:78`。
- 現有資料欄位：`backend/src/entities/work.entity.ts:34`、`backend/src/entities/planned-date.entity.ts:47`。
- 預估天數儲存型別：`backend/src/migrations/1761200000000-InitialSchema.ts:31`。

本文件除明確引述已確認規則外，端點細節、DTO、鎖定、錯誤碼與重送方式均為此次 SA 設計提案，不宣稱為既有實作或原始需求。

原始《日有作為-V1.1-開發規格書.md》尚未取得。交接單明定不能取代原規格（交接單第 5 行），因此 PO 已明確接受本次重建的範圍作為基線（M1-D1）。此決策不代表原需求已完整覆蓋；日後若取得原規格，須逐條對照，差異以變更需求處理。

M1 包含工作類型、工作基本資料、排程、完成／重新開啟、未排程查詢；DailyRecord 寫入與工時總量屬 M2，月曆整合介面屬 M3。

## 共通資料與回應

- 前綴 `/api/v1.1`。ID 為 UUID；日期為有效的 `YYYY-MM-DD`，接受範圍由 SA 定為 `1000-01-01`～`9999-12-31`；時間戳記為 UTC ISO 字串。
- 所有寫入拒絕未知欄位、錯誤型別、非法日期與非法列舉；不將字串數字當作數值接受。
- `estimatedDurationDays`：必填整數，範圍 1～65535。此為 SA 依現有儲存欄位固定的技術上限，不另加業務上限；前端與 API 一致驗證。
- `startDate`：候選開始日，可為 null。`firstPlannedDate` 為最早 ACTIVE 日期；沒有則 null。兩者不能互相代填。
- `plannedDateCount` 計算全部 ACTIVE 日期，包含過去。`hasSchedule = plannedDateCount > 0`；不允許客戶端寫入衍生欄位。
- Work 回應：`id,workTypeId,title,estimatedDurationDays,startDate,status,completedAt,outputModes,version,plannedDateCount,hasSchedule,firstPlannedDate,createdAt,updatedAt`。
- PlannedDate 回應：`id,date,state,source,holidayOverride,unverifiedConfirmed,calendarVersionId,cancelReason,cancelledAt`。
- 成功單筆直接回傳 DTO；清單回傳 `{items,page,pageSize,total}`。page 預設 1，pageSize 預設 20、最大 100。總數與頁面使用相同讀取快照。
- JSON 請求上限設為 8 MB；框架預設 100 KB 無法容納 65535 筆日期（評審 R5）。
- 錯誤統一 `{code,message,details?}`；欄位錯誤放 `details.fields`。不得回傳 SQL 或資料庫連線資訊。

## 工作類型

| 方法／路徑 | 輸入 | 結果 |
|---|---|---|
| GET /work-types | page,pageSize | 200，依名稱、id 排序 |
| POST /work-types | name,color | 201，WorkType DTO |
| PATCH /work-types/:id | name 或 color，至少一欄 | 200，WorkType DTO |
| DELETE /work-types/:id | 無 | 204；已有工作引用則 409 |

WorkType DTO 為 `id,name,color,createdAt,updatedAt`。name 去除前後空白後必須非空且最多 50 個 Unicode 碼點；保存修剪結果，大小寫不另轉換。color 為 `#RRGGBB`，可接受大小寫十六進位並統一存大寫。

名稱唯一性在服務層修剪後，由資料庫唯一鍵兜底。不沿用現有 `utf8mb4_unicode_ci` 唯一鍵，因其會誤判不同名稱為重複（評審 R1）。M1 須新增 migration：以 `LOWER(name)` 產生 `utf8mb4_bin` 生成欄位 `name_key` 並建立唯一鍵，取代 `uq_work_type_name`；不修改既有 migration。執行前須檢查既有名稱修剪後是否碰撞，不可直接覆寫。

刪除與新工作引用的競態以資料庫外鍵兜底；被軟刪除工作引用也禁止刪除。工作類型同時修改暫採最後成功交易的值；若原規格要求版本控制，須補入契約。

## 工作基本資料與清單

| 方法／路徑 | 輸入 | 結果 |
|---|---|---|
| POST /works | workTypeId,title,estimatedDurationDays,outputModes,startDate? | 201；IN_PROGRESS，version=1，零排程 |
| GET /works | page,pageSize,status?,workTypeId? | 200，未刪除工作清單 |
| GET /works/unscheduled | page,pageSize | 200，未刪除、IN_PROGRESS、零 ACTIVE |
| GET /works/:id | 無 | 200，Work DTO |
| PATCH /works/:id | version 及至少一個基本資料欄位 | 200，更新後 DTO |
| DELETE /works/:id | JSON `{version}` | 204，軟刪除 |

基本資料欄位為 workTypeId,title,estimatedDurationDays,outputModes,startDate。title 修剪後非空、最多 200 個 Unicode 碼點；outputModes 為 ADD／UPDATE 的非空集合，拒絕重複與未知值。POST 未給 startDate 視為 null；PATCH 未給欄位代表不變，只有 startDate 可設 null。

一般儲存不新增／取消／移動排程，不寫入 DailyRecord。完成工作仍可修改基本資料，禁止修改排程（M1-D2）。

清單依 createdAt 降序、id 升序；status 只接受 IN_PROGRESS／COMPLETED。未刪除的 WorkType 才可引用；不存在回傳 404。軟刪除工作在一般讀取與修改一律回傳 404，無復原 API。刪除只更新 deletedAt 與版本，不取消或移除既有 PlannedDate，不改寫 DailyRecord；M2 工時統計必須排除已刪除工作。

## 排程預覽

`POST /works/:id/schedule/preview`

請求：`{version,startDate,estimatedDurationDays}`。兩個排程參數必填，只作本次預覽，不回寫 Work；可由前端預填基本資料。拒絕 COMPLETED 或已刪除工作。

從 startDate 起（含當日）逐日往後尋找，收集指定數量的週一至週五且官方非放假日。週末一律排除，包括補班週六。逐年載入完整年度資料；走訪到缺資料年度即整體 422，`details.missingYears` 列出本次已知所需但缺少的年度，不回傳部分結果、不寫入排程。超出可接受日期範圍則 422。

200 回應：`{workId,version,startDate,estimatedDurationDays,dates,retainedDates,cancelDates,calendarVersions}`；dates 為重新計算的遞增日期字串，calendarVersions 為 `{year,versionId}` 陣列。retainedDates 為早於 startDate 而保留的 ACTIVE 日期；cancelDates 為 startDate 當天及之後、不在 dates 內而將被取消的 ACTIVE 項目 `{date,source}`，兩者均依日期升序。介面須在確認前列出 cancelDates，並標示其中的手動日期（SA 提案）。預覽不變動 Work、PlannedDate 或 DailyRecord。

## 年度放假日

`GET /holiday-calendar/holidays?year=2026`，供月曆標示放假日。200 回應 `{year,versionId,holidays}`；holidays 為 `{date,note}` 陣列，依日期升序，包含官方標示放假的週末。缺完整資料的年度回 `versionId=null` 與空陣列。畫面儲存排程時，calendarVersions 應使用此處取得的 versionId，確保使用者看到的與後端檢核的是同一版本。

## 排程讀取與儲存

`GET /works/:id/schedule?state=ACTIVE|CANCELLED|ALL&page=&pageSize=`，預設 ACTIVE，依 date、id 升序。

`PUT /works/:id/schedule`：

```json
{
  "version": 1,
  "mode": "MANUAL",
  "dates": [{"date":"2026-12-25","holidayOverride":true,"unverifiedConfirmed":false}],
  "calendarVersions": [{"year":2026,"versionId":"UUID"}]
}
```

- MANUAL：dates 為完整 ACTIVE 日期集合替換；空集合表示取消全部排程。
- AUTO：只替換 startDate 當天及之後的 ACTIVE 日期；早於 startDate 的 ACTIVE 日期一律保留原列，不論來源，也不得放入 dates（M1-D3）。
- 目標集合：MANUAL 為 dates；AUTO 為「早於 startDate 的既有 ACTIVE 日期」加上 dates。
- dates 不得重複，最大長度 65535（技術限制）。
- mode 為 AUTO 或 MANUAL，套用於本次新增日期。既有保留日期的 source、版本與確認旗標不變；不可藉重送覆寫其歷史；請求中對這些日期附帶的旗標不採用。
- AUTO 另必填 `startDate,estimatedDurationDays`，dates 必須與伺服器從 startDate 重新計算的結果完全相同，保留日期不計入 estimatedDurationDays，因此儲存後 plannedDateCount 可大於該值；新增列 source=AUTO、兩確認旗標 false、calendarVersionId 必填。此參數不改寫 Work。
- MANUAL 新增日期：完整資料且非候選工作日需 holidayOverride=true；缺年度資料需 unverifiedConfirmed=true。若缺資料日又是週末，兩個旗標都必須 true。完整資料的正常工作日不要求確認。
- calendarVersions 必須涵蓋所有需檢核年度；缺年度以 versionId=null 表示。儲存時若目前完整啟用版本與預覽／確認時不同，回傳 409 CALENDAR_CHANGED，要求重新顯示檢核結果並確認。
- 新增手動列使用交易內檢核的完整版本；缺資料時 calendarVersionId=null。多餘、矛盾的旗標須拒絕（400 VALIDATION_ERROR），不由伺服器替使用者假定已確認。同一請求同時缺兩種確認時，先回 UNVERIFIED_CONFIRMATION_REQUIRED。
- 成功 200 回傳 `{work,activePlannedDates}`，ACTIVE 日期依日期升序。
- AUTO 時，startDate 當天及之後的既有手動日期若不在 dates 內，同樣取消；若在 dates 內則保留原列與其 MANUAL 來源。此為 SA 依 M1-D3 的預設處理，PO 可另行調整。
- 原 ACTIVE 且仍在目標集合：保留原列；原 ACTIVE 不在目標集合：改 CANCELLED、USER_REMOVED、設定 cancelledAt；新加入：插入新 UUID。歷史 CANCELLED 不重新啟用。
- AUTO 必須經預覽／確認／儲存的 UI 流程；後端不可只相信客戶端 source 或日期集合，必須重新檢核。既有保留列可不重新驗證，新版本不得偷偷改寫其證據。

## 完成與重新開啟

`PATCH /works/:id/status`，輸入 `{version,status}`，成功 200 回傳 Work DTO。

- IN_PROGRESS → COMPLETED：取得 Work 鎖後，取一次時鐘，換算 Asia/Taipei 當日；同一交易設定 completedAt、status，取消 date 大於當日的 ACTIVE，原因 WORK_COMPLETED。今天與過去保留。
- COMPLETED → IN_PROGRESS：清空 completedAt，只改狀態，不恢復取消日期。
- 相同狀態且版本相符：200 原資料、不增加版本、不再次取消日期。
- stale version 一律 409；客戶端重讀後可對同狀態再次提交，不能為了重送略過版本檢查。
- 狀態與排程變更均不寫入 DailyRecord，不改寫原始預估與候選開始日。

## 交易、競態與失敗恢復

- Work 的每個寫入交易先以主鍵取得 pessimistic write lock，確認未刪除與 version 相符，再讀取／修改子資料。不得只依賴 ORM VersionColumn 自動阻擋過期更新。
- 鎖定 Work 必須是交易內第一個查詢；在此之前的一般讀取會固定舊快照，使後續子資料讀取過期（評審 R3）。
- 同一 Work 的基本資料、排程、完成、重新開啟、刪除都採相同鎖定規約；有實際變更的成功交易只增加一次 version。完全相同的排程 PUT 不增加版本。TypeORM 每次 UPDATE work 都會自動加版本，只改子資料則不會；因此每個有變更的交易須恰好執行一次 UPDATE work（評審 R4）。
- 建立工作與 outputModes 同一交易；任何失敗不得留下無輸出性質的工作。修改 outputModes 的刪除／插入與 Work 更新同一交易。
- AUTO／手動新增日期的版本檢核與寫入須使用同一 transaction manager。版本選擇與假日資料採一致快照；以 calendarVersions 與目前版本比較，匯入同時發生時結果必須可對應單一驗證快照。鎖定策略：取得 Work 鎖後，以 `active_year IN (...) ORDER BY active_year LOCK IN SHARE MODE` 讀取所有需檢核年度的啟用版本，持有至 commit；缺資料年度也要納入查詢，以阻擋同時匯入，因此交易須為 REPEATABLE READ。所有年度必須在 Work 鎖之後、任何一般讀取之前一次鎖齊；否則等待匯入後會沿用舊快照，讀不到新版本的假日內容。`loadCalendarOrThrow` 與 `getCoverage` 須改為可接受交易的 EntityManager，不得在排程儲存交易中使用現有的交易外版本（評審 R2）。預覽不需鎖定。
- 複數資源鎖定順序固定：Work → 按年度升序的假日版本；匯入流程若需相同資源必須遵守一致順序。
- 任一檢核、唯一鍵、外鍵或子資料寫入失敗，整筆 rollback。死鎖／鎖逾時須 rollback，回傳可重試錯誤，不可回傳成功或部分結果。
- POST 建立不承諾網路重送去重；失去回應時先查詢，不應盲目重送建立。PATCH／PUT 以 version 防止重複造成額外變更；DELETE 重送已刪除 ID 回 404。

## 錯誤碼

| HTTP | code | 條件 |
|---|---|---|
| 400 | VALIDATION_ERROR | 格式、型別、未知欄位、重複日期、空輸出集合 |
| 404 | WORK_NOT_FOUND / WORK_TYPE_NOT_FOUND | 不存在或工作已刪除 |
| 409 | WORK_TYPE_NAME_CONFLICT | 正規化名稱重複 |
| 409 | WORK_TYPE_IN_USE | 類型被工作引用 |
| 409 | VERSION_CONFLICT | Work 版本過期；details.currentVersion |
| 409 | WORK_COMPLETED | 已完成工作操作排程 |
| 409 | CALENDAR_CHANGED | 官方資料版本改變 |
| 413 | PAYLOAD_TOO_LARGE | 請求內容超過上限 |
| 422 | HOLIDAY_DATA_INCOMPLETE | AUTO 缺完整年度資料；details.missingYears |
| 422 | HOLIDAY_OVERRIDE_REQUIRED | 手動非工作日缺確認；details.dates |
| 422 | UNVERIFIED_CONFIRMATION_REQUIRED | 手動缺資料日未確認；details.dates |
| 422 | SCHEDULE_PREVIEW_MISMATCH | AUTO 日期與重新計算不符 |
| 422 | SCHEDULE_RANGE_EXCEEDED | 無法在日期範圍內取得要求天數 |
| 503 | TRANSACTION_RETRY_REQUIRED | 死鎖或鎖逾時且已 rollback |

檢核優先序：輸入格式 → Work 存在／鎖定 → version → 狀態 → 版本／日期檢核 → 寫入。完整錯誤對應須覆蓋框架驗證、外鍵與唯一鍵例外；未知錯誤 500，不洩漏內部細節。

## 交付閘門與待核對事項

- 原始規格未取得，PO 已接受重建基線（M1-D1）；仍不得宣稱此草案保留全部 V1.1 需求。檢索範圍與結果見 `../qa/M1-契約審查與驗收案例.md`。
- 技術評審結論已納入。以下 SA 預設仍可由 PO 調整： AUTO 對起始日後手動日期的處理、日期範圍、列表排序與無版本 WorkType 修改。
- A5、A6、A8 留 M2 前確認；不影響本文件規定的 DailyRecord 不變性。
- Developer 應以後續 commit 更新過時註解、補 migration 差異與交易設計；本次只建立 SA／QA 文件。
- QA 案例見 `../qa/M1-契約審查與驗收案例.md`；各案例的執行狀態以該文件為準。
