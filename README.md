# 家用帳本

家庭收支管理：從銀行與信用卡對帳單看長期平均收支，並管理每月帳單、薪資、投資投入及股息。完整需求見 [公開版規格書](docs/specification.md)。

```sh
npm install
npm run build
npm run start -- --port 3000
```

開啟 http://127.0.0.1:3000 。程式不含任何示範或假資料，新帳本一律從空白開始。

未設定資料庫時為本機模式：資料位於 `.ledger-data/ledger.json`，照片位於 `.ledger-data/attachments/`，`LEDGER_DATA_DIR` 可改放其他目錄。本機模式沒有對帳單資料，「收支概況」只顯示空白說明。

```sh
npm test
npm run test:e2e
```

設定 `TEST_DATABASE_URL`（可拋棄的 Postgres 或 Neon 分支）時，`npm test` 另跑資料庫測試，`npm run test:e2e` 另以資料庫模式跑一輪帳本流程；測試使用獨立 schema 或帳本代號，不碰正式帳本。

瀏覽器測試需本機安裝 Google Chrome，並在 3101 埠（本機模式，暫存目錄，預設月薪 68,000 只供測試）與 3102 埠（Google 登入模式，使用測試專用假憑證，不連線 Google）啟動獨立測試伺服器；先完成 build。測試結果與畫面位於 `test-results/`、`artifacts/`。測試不操作既有帳本。


## Google 登入

未設定時本機免登入。要啟用登入：

1. 在 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) 建立「OAuth 用戶端 ID」，類型選「網頁應用程式」。
2. 「已授權的重新導向 URI」填 `http://localhost:3000/api/auth/callback`（正式網址則填 `https://<網域>/api/auth/callback`）。
3. 複製 `.env.example` 為 `.env.local`，填入用戶端 ID、密鑰、`AUTH_SECRET` 與允許的 Email，重新 `npm run build` 後啟動，並用 `AUTH_URL` 的網址開啟。

只有 `ALLOWED_EMAILS` 內、且 Google 已驗證的 Email 能登入；從名單移除後，既有登入立即失效。登入狀態保留 7 天。變數只填一部分，或部署在 Vercel 卻未設定時，所有頁面與 API 會鎖定並顯示缺少的變數名稱。

## Neon 資料庫

未設定 `DATABASE_URL` 時，資料存在本機 `.ledger-data/`。設定後改存 Postgres（Neon），所有登入的家人共用同一本帳本。

1. 在 [Neon](https://console.neon.tech) 建立專案（建議選 Singapore，與 `vercel.json` 設定的 Vercel 函式地區 `sin1` 相同），Connect 選「Pooled connection」，複製連線字串到 `.env.local` 的 `DATABASE_URL`。
2. 視需要設定 `LEDGER_DEFAULT_SALARY`（預設月薪，私人資訊只放環境變數；設定後即以此為準，可隨時修改）。
3. 第一次讀寫時會自動建立資料表；新的雲端帳本是空的。
4. 要把本機既有帳本與照片搬上去：

```sh
npm run db:import
```

雲端帳本已有修改時腳本會拒絕覆寫；確定要以本機資料取代才加 `-- --force`。

介面沒有清空帳本的功能；API 的 `reset` 只在設定 `LEDGER_ALLOW_RESET=1` 時可用，僅供自動測試的暫存帳本。每次修改都在交易中鎖定帳本列，同時操作不會互相覆蓋，並記錄操作者與時間於 `ledger_events`。部署到 Vercel 時，在專案的 Environment Variables 設定 Google 登入與 `DATABASE_URL` 等變數；照片在瀏覽器上傳前會自動縮成長邊 2000px 的 JPEG（通常數百 KB），以符合 Vercel 約 4.5 MB 的請求上限並節省資料庫空間。

## 收支概況

總覽頁依已匯入的銀行與信用卡對帳單，顯示平均每月收入、日常支出與結餘（含每月範圍與儲蓄率）、每月長條圖、大額一次性支出與投資淨投入。只計入所有對帳單都已到齊的月份。

資料來自資料庫的 `cashflow_monthly`、`cashflow_oneoff` 與（選用的）`cashflow_income_oneoff` 檢視表。收入分成經常性收入（固定薪資、股息、利息）與一次性收入（年終、獎金、稿費、退稅等）：平均與儲蓄率只用經常性收入，一次性收入另列期間合計，並疊在圖表的收入長條上方；公司代墊款的報帳入帳不算收入。哪筆交易算薪資、支出、自家帳戶轉帳或投資的分類規則含私人帳戶資訊，只存在資料庫，不放在這個公開儲存庫；資料庫沒有這兩個檢視表時，總覽顯示「還沒有對帳單資料」。

「資產」頁讀資料庫的 `asset_balances` 檢視表（各銀行帳戶與證券帳戶每月底的餘額或市值）與 `fx_rates`（外幣換算台幣的匯率）；對帳單看不到的資產可以記在 `asset_manual`。資料庫沒有這些檢視表時，資產頁顯示「還沒有餘額資料」。

## 新手操作

帳單頁的「本月進度」列出設定固定帳單、帳單收齊、投入與股息、薪資入帳四步，未完成的步驟可直接前往處理。帳單頁把本月固定帳單、草稿與已存帳單整合在同一張清單，點帳單名稱可查看或修改；「上傳帳單照片」會建立一張附照片的草稿：若已在側欄「設定」填入 Gemini API key，會先用 Gemini 讀出名稱、金額與期限並預填，仍需核對後確認；未設定或辨識失敗則為空白草稿，對照照片填寫；收入與投資頁用一張表單填寫薪資、入帳日、投入與股息。尚未填完可保留草稿；誤建的草稿可確認後刪除。切換頁籤或月份時，系統會提醒未儲存修改；儲存失敗會保留輸入。

「本月帳單都已加入」只確認帳單沒有缺漏，不代表已繳款。「本月預計剩餘」會在帳單確認完整、投入及股息已填後顯示，並非銀行餘額。手機近半年圖表一次顯示六個月份，全年可左右滑動。

## 公開儲存庫範圍

### 帳單照片辨識（Gemini）

在側欄「設定」貼上 Google AI Studio 建立的 Gemini API key，儲存前會先向 Google 驗證。key 以 AES-256-GCM 加密（密鑰由 `AUTH_SECRET` 或 `LEDGER_SETTINGS_SECRET` 衍生）後存入 `app_settings` 資料表（本機模式為 `settings.json`），頁面之後只顯示末四碼，可隨時替換或移除；更換 `AUTH_SECRET` 後需重新輸入。也可改用伺服器環境變數 `GEMINI_API_KEY`（設定頁的 key 優先），`GEMINI_MODEL` 可指定預設模型（預設 `gemini-3.8-flash`，設定頁亦可修改）。照片會傳送給 Google 辨識；免費方案的資料可能被 Google 用於改進服務。

### 對帳單自動匯入（Google Drive）

需要雲端資料庫。流程：Drive 裡的 Apps Script（`public/drive-sync.js`，設定頁可複製）每天列出對帳單資料夾（含所有子資料夾，名稱含「證券」的略過；設在最上層即可涵蓋每年新增的年份資料夾）的 PDF，詢問 `/api/sync/files` 哪些是新的，只上傳新檔；伺服器以同步金鑰驗證（設定頁建立，只存雜湊、只顯示一次），存入 `statement_imports` 後在背景用 Gemini 讀出每筆交易。讀取結果會做算術核對：存款的期初＋交易＝期末、逐筆餘額相符；信用卡的上期－繳款＋消費＝本期應繳；同銀行同月份已匯入過的會標示重複並拒絕匯入。總覽頁「新的對帳單」顯示明細與核對結果，按「匯入」才寫入 `bank_transactions`（信用卡帳單同時建立或更新當期卡費帳單），按「略過」則不再出現。有密碼的 PDF 與證券對帳單不會自動匯入。已由舊流程匯入的檔案以檔名比對，不會重複上傳。

### 帳單自動判定

- 應繳金額為 0 的帳單（例如信用卡本期不用繳）顯示「免繳」，不列入未繳。
- 設為自動扣款的帳單：匯入的存款明細中，在期限前後 7 天內有同金額的扣款，就以那天記為已繳；沒有明細可比對時，過了扣款日即視為已繳（以期限日記錄）。若實際扣款失敗，按「撤銷已繳」後該帳單改為手動繳款，不會再被自動記為已繳。

這份儲存庫包含程式碼、測試與去識別化規格。測試用的金額均為虛構；本機帳本、對帳單、帳單照片、交易分類規則、私人規格、環境設定及測試截圖不納入版本控制。
