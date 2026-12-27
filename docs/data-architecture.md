# 家用帳本資料架構設計：JSONB 文件 → 正規化資料表

版本 v0.27 草稿｜2026-12-07｜狀態：設計＋實作已完成，待遷移執行與合併

## 1. 為什麼改

現在的帳本是一整個 JSONB 文件：`ledgers` 表只有一列（`id = 'household'`），
所有帳單、草稿、排程、薪水、投入、股息都包在 `data` 欄位裡。
這個設計在 v0.24 是刻意選的（見 `docs/specification.md` §12），
當時就寫明拆表「延後到需要以 SQL 查詢或 Drive 匯入時再做；屆時可由 JSONB 文件直接轉換」。
現在就是那個時候，原因有三個：

1. **在 Neon 看不到資料**：Jackie 在 Tables 畫面只看到一列 JSON，
   無法直接看到每一筆卡費，也無法用 SQL 問問題（例如「今年卡費總共多少」）。
2. **無法在資料庫層防呆**：重複匯入同一張卡費、金額為負、月份格式錯誤，
   都只能靠程式檢查，資料庫本身擋不住。
3. **Drive 匯入需要逐筆操作**：下一階段的 Drive 自動匯入要逐筆比對、去重，
   逐筆資料列比整包 JSON 好處理得多。

## 2. 設計原則（不變的東西）

- **商業邏輯零改動**：`lib/store.ts` 的 `apply`、`lib/summary.ts` 的 `summarize`、
  `lib/model.ts` 的型別、`app/page.tsx` 與 `app/bill-manager.tsx` **一個字都不動**。
  計算規則（帳單歸月、卡費計支出、信用卡代繳不重複計、餘額只在資料齊全時顯示）
  行為完全不變。
- **只換 persistence 層**：所有資料庫存取本來就集中在 `lib/repository.ts`
 （`loadLedger` / `runAction` / 附件），重構只動這一層，
  加上 `lib/db-schema.ts` 與 `scripts/db-import.mjs`。
- **本機模式不變**：沒有 `DATABASE_URL` 時仍走本機 JSON 檔（`lib/store.ts` 的檔案模式），
  正規化只影響 Postgres 模式。
- **登入、環境變數、金額計算規則不動**。

## 3. 新 schema 概覽

```
households          一戶一列：當前月份、預設月薪、是否同步過、版本
  ├─ bills          一筆帳單一列（已確認的帳單，含已繳／逾期／已移除）
  ├─ drafts         一份草稿一列（待核對，含銀行對帳單草稿）
  │    └─ draft_rows  銀行對帳單草稿的逐筆明細（legacy 欄位 rows）
  ├─ schedules      一項固定帳單一列（每月／每兩月／每年）
  ├─ entries        一筆分錄一列（月底薪資入帳、舊費用／調整）
  ├─ investments    一戶一月一列：當月投入與股息（null＝待填、0＝確認沒有）
  ├─ salary_receipts 一戶一月一列：薪資實際入帳日
  ├─ completed_months 一戶一月一列：該月帳單是否已確認收齊
  ├─ ledger_events  不變：每次修改的操作紀錄（操作、操作者、版本、時間）
  └─ attachments    不變：帳單照片（bytea，限同一本帳本存取）
ledgers             保留不動：舊 JSONB 文件整列凍結當備份，新程式不再讀寫 data。
                    ledger_events / attachments 的外鍵仍指向 ledgers(id)，
                    因為 ledgers 仍是每戶身分識別的 anchor 列。
```

### 3.1 金額：整數分（cents）

- 所有金額欄位都是 `bigint`，單位為**分**（NT$ 1 元＝100 分），
  程式裡的金額仍是整數新台幣（元），在 repository 邊界換算（`元 × 100 ⇄ 分 ÷ 100`）。
- 為什麼用分不用浮點：浮點會有 0.1 + 0.2 問題；整數分永遠精確。
- 為什麼用 `bigint` 不用 `integer`：系統允許的最大金額是 999,999,999 元，
  換算成分是 99,999,999,900，超過 `integer` 上限（2,147,483,647），
  所以必須用 `bigint`。讀回時以 `Number()` 轉回 JS number（< 2^53，精確）。
- 閱讀輔助：另建檢視表 `v_bills` / `v_monthly_totals`，金額以元顯示，
  方便直接在 Neon Tables / SQL Editor 閱讀（見 §7）。

### 3.2 欄位對照（JSONB → 新表，一個都不能少）

| JSONB 位置 | 新位置 | 備註 |
|---|---|---|
| `Snapshot.month` | `households.current_month` | `YYYY-MM` |
| `Snapshot.salary`（預設月薪） | `households.salary_cents` | 元→分 |
| `Snapshot.synced` | `households.synced` | 舊版模擬同步旗標，已不使用 |
| `Bill` / `Draft` 共通：`id` | `bills.id` / `drafts.id` | 主鍵，沿用原 UUID／字串 |
| `title`、`month`、`due`、`amount` | 同名欄位（`due` 為 `date`；草稿 `due` 可空，空字串存 NULL） | `amount_cents` |
| `source` | `source` | `CHECK IN ('paper','card','bank')` |
| `manual`、`amountUnfilled`、`coveredByCard`、`autoDebit` | `manual`、`amount_unfilled`、`covered_by_card`、`auto_debit` | 布林，預設 false |
| `scheduleId` | `schedule_id` | FK → `schedules(id)`，刪除設 NULL |
| `attachmentId` | `attachment_id` | FK → `attachments(id)`，刪除設 NULL |
| `original {title,month,due,amount}` | `original_title`、`original_month`、`original_due`、`original_amount_cents` | 全空＝沒有 original |
| `Draft.rows[] {id,date,label,amount,kind}` | `draft_rows` | 主鍵 `(household_id, id)`；另加 `position` 保序 |
| `Bill.paidOn` | `bills.paid_on` | `date`，NULL＝未繳 |
| `Bill.voidedOn` | `bills.voided_on` | `timestamptz`，NULL＝有效 |
| `Schedule {id,title,source,startMonth,endMonth,interval,dueDay,autoDebit,coveredByCard}` | `schedules` | 同名 snake_case 欄位 |
| `Entry {id,date,label,amount,kind}` | `entries` | 主鍵 `(household_id, id)`（薪資分錄的 id 固定為 `salary-<月份>`，各家戶都有同名列）；`entry_date` 為 `date` |
| `investments[month] {amount,dividends}` | `investments` | 主鍵 `(household_id, month)`；NULL 保留 |
| `salaryReceipts[month]` | `salary_receipts` | 主鍵 `(household_id, month)`；`received_on` 為 `date` |
| `completedMonths[month]` | `completed_months` | 主鍵 `(household_id, month)`；`completed` 布林 |
| —（陣列順序） | 各表 `position` | 舊 JSON 陣列順序即畫面順序，寫入時以陣列索引保存，讀出時 `ORDER BY position, id` |

### 3.3 防呆約束

- **防重複匯入**：`bills` 部分唯一索引
  `UNIQUE (household_id, month, title) WHERE source = 'card' AND voided_on IS NULL`。
  同一張卡同一個月只能有一筆有效卡費；重複匯入會被資料庫擋下。
  備註：規格上每家銀行每月只有一張信用卡帳單，此約束即為該規則的資料庫版。
- **金額**：所有金額欄位 `CHECK (amount_cents >= 0)`（`investments` 兩欄為可空，空值不檢查）。
- **月份／日期格式**：`month` 用 `CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$')`；
  `due`、`paid_on`、`received_on`、`entry_date` 皆為 `date` 型別，格式錯誤進不了庫。
- **週期**：`schedules.interval CHECK IN (1,2,12)`，`due_day CHECK 1..31`。
- **外鍵**：全部 `ON DELETE CASCADE`（戶刪則全刪；實務上戶不會刪），
  `schedule_id` / `attachment_id` 為 `ON DELETE SET NULL`。

### 3.4 併發與版本

- 與舊設計相同：每次寫入都在交易內以 `SELECT … FOR UPDATE` 鎖定 `households` 列，
  整包套用、版本＋1、寫 `ledger_events`、提交；驗證失敗整筆回滾。
  `households.version` 的語意與舊 `ledgers.version` 完全相同（每次成功修改＋1），
  遷移時直接沿用舊版本號（線上目前為 2）。
- 每列另有 `version` / `updated_at`：`saveSnapshot` 先在記憶體比對寫入前後的
  快照，只對新增／內容真的改變的列做 upsert（多列一批寫入），該列才
  `version + 1`；內容不變的列完全不動，避免每次寫入都洗掉全部時間戳記。
  只刪除真的被移除的列（`DELETE … WHERE id = ANY($2)`）。

## 4. 讀寫路徑（repository 實作策略）

`lib/repository.ts` 仍是唯一資料庫入口，對外函式簽名不變
（`loadLedger` / `runAction` / `storeAttachment` / `loadAttachment` /
`storageMode` / `emptyLedger` / `errorResponse`）。

- **讀**：`loadLedger()` 以一次 `UNION ALL` 查詢（每表 `to_jsonb` 一列）讀出
  全部資料，在記憶體依 kind 分組、依 `position` 排序後組回一個 `Snapshot`
  （分→元換算），再走原本的 `withConfiguredSalary` → `present()`。
  UI 拿到的物件形狀與以前一模一樣。一次查詢是刻意設計：初版用 8 次循序
  查詢載入，在慢速連線上讓每次寫入慢到觸發連線池 10 秒逾時
  （`tests/db.test.cjs` 的 8 並行寫入測試失敗；舊版單次 JSONB 查詢則通過）。
  金額經 JSON 回傳為數字、日期為 ISO 字串，轉換函式兩種形式都接受。
- **寫**：`runAction()` 在交易內鎖定戶列 → 從各表組出 `Snapshot` →
  原本的 `apply()` 在記憶體跑商業規則（完全不動）→
  只把「改變的部分」寫回各表（見 §3.4 的 diff 寫回）→
  `households.version + 1` → `ledger_events` 記一筆 → 提交。
  `apply()` 是原地修改（`drafts.push` 等），且 `withConfiguredSalary`
  只是淺拷貝，所以寫入前必須對載入的快照做深拷貝當 diff 基準，
  否則 diff 會拿被改過的快照跟自己比、什麼都寫不回去。
- **為什麼是整包語意、diff 寫回**：舊設計每次寫入也是整包 JSONB 重寫，
  整包套用（`apply()`）與舊語意完全一致，且 `apply()` 是唯一的規則來源，
  不會有「SQL 改的跟記憶體改的不一致」的問題；diff 只影響「寫回時發幾條
  SQL」，不影響寫入內容。交易＋列鎖保證併發安全
  （`tests/db.test.cjs` 的 8 並行寫入測試須通過）。
- **檔案模式**：`lib/store.ts` 的本機 JSON 模式完全不動。

## 5. 遷移計畫

檔案：`scripts/migrate-to-normalized-schema.sql`（在 Neon SQL Editor 或 `psql` 執行，
執行前後都附核對查詢）。原則：

1. **先備份**：`CREATE TABLE ledgers_backup_20261207 AS SELECT * FROM ledgers;`
   另 `ledgers` 原列本身也保留不刪，雙重備份。
2. **建新表**：與 `lib/db-schema.ts` 的 `SCHEMA_SQL` 完全相同的 DDL
   （`CREATE TABLE IF NOT EXISTS`，可重跑）。
3. **搬資料**：從 `ledgers.data` 用 `jsonb_array_elements` / `jsonb_each` 逐表插入，
   全部 `ON CONFLICT DO NOTHING`，可重跑；金額 ×100 轉分。
4. **核對**（遷移前後各跑一次，見 SQL 檔 §D）：
   - 逐筆：5 筆卡費的銀行、月份、金額（元）、應繳日、已繳狀態必須一字不差；
   - 彙總：`bills` 筆數＝JSONB 內筆數；每月卡費合計＝JSONB 彙總；
   - `ledger_events`、`attachments` 筆數前後一致；
   - 孤兒檢查：`schedule_id` / `attachment_id` 全部找得到對應列；
   - `households.version`＝舊 `ledgers.version`。
5. **順序**：程式碼與遷移 SQL 就緒 → 執行遷移並核對 → 合併 PR 上正式站。
   遷移後、合併前的空窗期，舊程式仍讀寫 JSONB（新表不受影響）；
   合併後新程式改讀新表。空窗期請勿在正式站操作帳本（執行者會在數分鐘內完成合併）。

## 6. 回滾計畫

- **遷移後、合併前發現問題**：新表是純新增，舊程式完全不受影響；
  直接刪除新表（或放著不管），不用回滾。
- **合併後發現問題**：立即在 Vercel 將正式部署回滾到上一個部署
  （`dpl_8xVSdZVNp243Q9LdSPJhYY1YWj2S`，PR #5 合併後的正式站，
  main `7a1f0026b869f4bc71d3963cf3473d80aa211836`；回滾前請先在 Vercel
  部署清單確認目前正式部署仍是這一個），
  舊程式會繼續讀寫 `ledgers` JSONB——遷移沒有改過它，資料完好。
  問題修好後重新遷移（冪等，可重跑）再部署。
- **絕對不要做的事**：不要手動改 `ledgers.data` 去「配合」新表；
  兩個來源永遠以遷移當下的 JSONB 為準。

## 7. 閱讀用檢視表

```sql
CREATE OR REPLACE VIEW v_bills AS
SELECT household_id, title, month, amount_cents / 100 AS amount_nt,
       due, paid_on, source, voided_on IS NOT NULL AS voided
FROM bills ORDER BY month, title;
```

（完整定義見遷移 SQL §E；另有 `v_monthly_totals` 可直接看每月收支彙總。）

## 8. 驗證清單

- [x] `npm test`：`store.test.cjs` 與 `auth.test.cjs` 合計 13 組全數通過；
  `db.test.cjs` 7/7 通過（含 8 並行寫入測試；見測試檔開頭說明，
  以 `TEST_DATABASE_URL` 指向可拋棄資料庫）。
- [ ] Vercel 預覽部署 READY（等同 `next build` 通過）。
- [x] 遷移乾跑：交易內執行遷移 SQL 後 `ROLLBACK`，核對查詢全數通過。
- [ ] 遷移實跑：核對查詢全數通過（5 筆卡費逐筆一致）。
- [ ] 合併後正式部署 READY，正式站開啟正常，帳本數字與遷移前一致。

## 9. 未來清理（本次不做）

- 驗證通過且觀察一段時間後，再決定是否刪除 `ledgers.data` 或整張 `ledgers` 表；
  刪除前須先將 `ledger_events` / `attachments` 的外鍵改指到 `households(id)`。
- `scripts/db-import.mjs` 已改寫為寫入新表；舊的整包 JSONB 匯入邏輯不再使用。
- `scripts/migrate-to-normalized-schema.sql` 是本次遷移的一次性腳本，遷移已完成，保留作為紀錄。

## 10. 遷移後新增的資料表與檢視表（2026-12-24 更新）

正規化之後，對帳單匯入與分析又加了下列資料表。建表語句都在 `lib/db-schema.ts`，啟動時以 `CREATE TABLE IF NOT EXISTS` 建立。

| 資料表 | 用途 |
|---|---|
| `bank_transactions` | 已匯入的銀行與信用卡交易，一筆一列；`source_file`＋`source_seq` 指回原始對帳單。沒有 `ledger_id`。 |
| `statement_imports` | Drive 傳來的每份 PDF：原檔（`bytes`）、雜湊、狀態（received／parsed／failed／imported／skipped）、讀出的內容與核對結果。舊帳單補存的原檔狀態為 imported，`note` 註明補存。 |
| `statement_files` | 補存原檔前，用檔名對應 Drive 檔案 ID 的對照表；原檔都已存入 `statement_imports` 後只作備援。 |
| `cash_income` | 手動記錄的現金收入（月份、名稱、金額）。 |
| `cash_spend` | 手動記錄的現金大額支出；`from_bank` 為真時只把金額從日常支出改列大額支出（程式在 `lib/cashflow.ts` 的 `applyCashSpend` 處理）。 |
| `app_settings` | 加密後的 Gemini API key、同步金鑰雜湊等設定。 |

讀取用的檢視表（`cashflow_monthly`、`cashflow_oneoff`、`cashflow_income_oneoff`、`cashflow_daily_groups`、`asset_balances`、`fx_rates` 等）含交易分類規則與私人帳戶資訊，只存在資料庫，不在這個儲存庫。程式找不到這些檢視表時，總覽與資產頁顯示「還沒有資料」，不會出錯。

### 原檔與明細的對應
- 信用卡帳單（`bills.source = 'card'`）的標題由銀行名稱推得，例如「某某商業銀行」→「某某信用卡」、「中國信託」→「中信信用卡」；以標題＋帳單月份查 `bank_transactions` 取得明細。
- 原檔：先找同檔名、狀態 imported 的 `statement_imports`，找不到才用 `statement_files` 的 Drive 連結。

### 測試
- `tests/db.test.cjs` 在 `TEST_DATABASE_URL` 指向的拋棄式資料庫上建立獨立 schema，涵蓋上述資料表的匯入、去重、補存原檔流程；GitHub Actions 每次推送都會執行。
