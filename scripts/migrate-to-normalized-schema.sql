-- ============================================================================
-- 家用帳本：JSONB 文件 → 正規化資料表 遷移腳本（v0.27）
-- 設計說明見 docs/data-architecture.md。
--
-- 用法：在 Neon 控制台 SQL Editor（database: neondb，branch: main）整份貼上執行，
-- 或以 psql 執行本檔。執行前後請跑 §D 的核對查詢逐筆比對。
--
-- 安全原則：
--   * 全部陳述都是 IF NOT EXISTS / ON CONFLICT DO NOTHING，可重跑。
--   * 舊的 ledgers JSONB 資料完全不動；另建 ledgers_backup_20261207 當備份。
--   * 金額由元 ×100 轉為分（bigint）；核對查詢以元顯示，方便與帳單比對。
--   * 建議先以交易包起來乾跑一次（BEGIN; …; ROLLBACK;）確認無誤再實跑。
-- ============================================================================

-- --------------------------------------------------------------------------
-- §A 備份：遷移前的 ledgers 整表快照（第一次執行才建立，之後重跑不覆寫）
-- --------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'ledgers')
     AND NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'ledgers_backup_20261207') THEN
    EXECUTE 'CREATE TABLE ledgers_backup_20261207 AS SELECT * FROM ledgers';
  END IF;
END $$;

-- --------------------------------------------------------------------------
-- §C0 遷移前檢查：以下四條必須都回傳 0，否則先修資料再遷移
-- --------------------------------------------------------------------------
SELECT count(*) AS bills_bad_due FROM ledgers, jsonb_array_elements(data->'bills') b
  WHERE (b->>'due') IS NULL OR (b->>'due') !~ '^\d{4}-\d{2}-\d{2}$';
SELECT count(*) AS bills_bad_amount FROM ledgers, jsonb_array_elements(data->'bills') b
  WHERE (b->>'amount') IS NULL OR (b->>'amount') !~ '^\d+$';
SELECT count(*) AS orphan_schedule_refs
  FROM ledgers l, jsonb_array_elements(COALESCE(l.data->'bills', '[]'::jsonb)) b
  WHERE b->>'scheduleId' IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM ledgers l2, jsonb_array_elements(COALESCE(l2.data->'schedules', '[]'::jsonb)) s WHERE s->>'id' = b->>'scheduleId');
SELECT count(*) AS orphan_attachment_refs
  FROM ledgers l, jsonb_array_elements(COALESCE(l.data->'bills', '[]'::jsonb)) b
  WHERE b->>'attachmentId' IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.id = (b->>'attachmentId')::uuid);

-- --------------------------------------------------------------------------
-- §B 建表：與 lib/db-schema.ts 的 SCHEMA_SQL 完全相同（兩邊須保持同步）
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS households (
  id text PRIMARY KEY,
  current_month text NOT NULL CHECK (current_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  salary_cents bigint NOT NULL DEFAULT 0 CHECK (salary_cents >= 0),
  synced boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
CREATE TABLE IF NOT EXISTS ledgers (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
CREATE TABLE IF NOT EXISTS ledger_events (
  id bigserial PRIMARY KEY,
  ledger_id text NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
  action text NOT NULL,
  actor text,
  version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ledger_events_ledger_idx ON ledger_events (ledger_id, created_at DESC);
CREATE TABLE IF NOT EXISTS attachments (
  id uuid PRIMARY KEY,
  ledger_id text NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text NOT NULL,
  bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attachments_ledger_idx ON attachments (ledger_id);
CREATE TABLE IF NOT EXISTS schedules (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title text NOT NULL,
  source text NOT NULL CHECK (source IN ('paper', 'card')),
  start_month text NOT NULL CHECK (start_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  end_month text CHECK (end_month IS NULL OR end_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  interval smallint NOT NULL CHECK (interval IN (1, 2, 12)),
  due_day smallint NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  auto_debit boolean NOT NULL DEFAULT false,
  covered_by_card boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS schedules_household_idx ON schedules (household_id, position);
CREATE TABLE IF NOT EXISTS bills (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title text NOT NULL,
  month text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  due date NOT NULL,
  amount_cents bigint NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  source text NOT NULL CHECK (source IN ('paper', 'card', 'bank')),
  manual boolean NOT NULL DEFAULT false,
  amount_unfilled boolean NOT NULL DEFAULT false,
  covered_by_card boolean NOT NULL DEFAULT false,
  auto_debit boolean NOT NULL DEFAULT false,
  schedule_id text REFERENCES schedules(id) ON DELETE SET NULL,
  attachment_id uuid REFERENCES attachments(id) ON DELETE SET NULL,
  original_title text,
  original_month text CHECK (original_month IS NULL OR original_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  original_due date,
  original_amount_cents bigint CHECK (original_amount_cents IS NULL OR original_amount_cents >= 0),
  paid_on date,
  voided_on timestamptz,
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bills_household_month_idx ON bills (household_id, month, position);
CREATE INDEX IF NOT EXISTS bills_schedule_idx ON bills (household_id, schedule_id, month);
CREATE UNIQUE INDEX IF NOT EXISTS bills_card_unique_idx ON bills (household_id, month, title)
  WHERE source = 'card' AND voided_on IS NULL;
CREATE TABLE IF NOT EXISTS drafts (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title text NOT NULL,
  month text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  due date,
  amount_cents bigint NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  source text NOT NULL CHECK (source IN ('paper', 'card', 'bank')),
  manual boolean NOT NULL DEFAULT false,
  amount_unfilled boolean NOT NULL DEFAULT false,
  covered_by_card boolean NOT NULL DEFAULT false,
  auto_debit boolean NOT NULL DEFAULT false,
  schedule_id text REFERENCES schedules(id) ON DELETE SET NULL,
  attachment_id uuid REFERENCES attachments(id) ON DELETE SET NULL,
  original_title text,
  original_month text CHECK (original_month IS NULL OR original_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  original_due date,
  original_amount_cents bigint CHECK (original_amount_cents IS NULL OR original_amount_cents >= 0),
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS drafts_household_month_idx ON drafts (household_id, month, position);
CREATE TABLE IF NOT EXISTS draft_rows (
  id text NOT NULL,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  draft_id text NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  row_date date NOT NULL,
  label text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  kind text NOT NULL CHECK (kind IN ('income', 'expense', 'reconciliation')),
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, id)
);
CREATE INDEX IF NOT EXISTS draft_rows_draft_idx ON draft_rows (draft_id, position);
CREATE TABLE IF NOT EXISTS entries (
  id text NOT NULL,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  entry_date date NOT NULL,
  label text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  kind text NOT NULL CHECK (kind IN ('income', 'expense', 'reconciliation')),
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, id)
);
CREATE INDEX IF NOT EXISTS entries_household_date_idx ON entries (household_id, entry_date, position);
CREATE TABLE IF NOT EXISTS investments (
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  month text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  amount_cents bigint CHECK (amount_cents IS NULL OR amount_cents >= 0),
  dividends_cents bigint CHECK (dividends_cents IS NULL OR dividends_cents >= 0),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, month)
);
CREATE TABLE IF NOT EXISTS salary_receipts (
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  month text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  received_on date NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, month)
);
CREATE TABLE IF NOT EXISTS completed_months (
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  month text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  completed boolean NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, month)
);
CREATE OR REPLACE VIEW v_bills AS
SELECT household_id, id, title, month, amount_cents / 100 AS amount_nt,
  due, paid_on, source, covered_by_card, voided_on IS NOT NULL AS voided, schedule_id
FROM bills ORDER BY month, title;
CREATE OR REPLACE VIEW v_monthly_totals AS
SELECT b.household_id, b.month,
  count(*) FILTER (WHERE b.voided_on IS NULL) AS bills_count,
  (coalesce(sum(b.amount_cents) FILTER (WHERE b.voided_on IS NULL AND b.source <> 'bank' AND NOT b.covered_by_card), 0) / 100)::bigint AS expenses_nt,
  (coalesce(sum(b.amount_cents) FILTER (WHERE b.voided_on IS NULL AND b.source = 'card'), 0) / 100)::bigint AS card_total_nt,
  i.amount_cents / 100 AS investment_nt,
  i.dividends_cents / 100 AS dividends_nt
FROM bills b LEFT JOIN investments i ON i.household_id = b.household_id AND i.month = b.month
GROUP BY b.household_id, b.month, i.amount_cents, i.dividends_cents;

-- --------------------------------------------------------------------------
-- §C 搬資料：從 ledgers.data 逐表插入（全部 ON CONFLICT DO NOTHING，可重跑）
-- 順序：households → schedules → bills → drafts → draft_rows → entries →
-- investments → salary_receipts → completed_months
-- --------------------------------------------------------------------------
INSERT INTO households (id, current_month, salary_cents, synced, version, updated_at, updated_by)
SELECT id, data->>'month', COALESCE((data->>'salary')::bigint, 0) * 100,
  COALESCE((data->>'synced')::boolean, false), version, updated_at, updated_by
FROM ledgers
ON CONFLICT (id) DO NOTHING;

INSERT INTO schedules (id, household_id, title, source, start_month, end_month, interval, due_day, auto_debit, covered_by_card, position)
SELECT s.item->>'id', l.id, s.item->>'title', s.item->>'source', s.item->>'startMonth',
  NULLIF(s.item->>'endMonth', ''), (s.item->>'interval')::smallint, (s.item->>'dueDay')::smallint,
  COALESCE((s.item->>'autoDebit')::boolean, false), COALESCE((s.item->>'coveredByCard')::boolean, false),
  s.pos - 1
FROM ledgers l, jsonb_array_elements(COALESCE(l.data->'schedules', '[]'::jsonb)) WITH ORDINALITY AS s(item, pos)
ON CONFLICT (id) DO NOTHING;

INSERT INTO bills (id, household_id, title, month, due, amount_cents, source, manual, amount_unfilled,
  covered_by_card, auto_debit, schedule_id, attachment_id,
  original_title, original_month, original_due, original_amount_cents, paid_on, voided_on, position)
SELECT b.item->>'id', l.id, b.item->>'title', b.item->>'month', (b.item->>'due')::date,
  COALESCE((b.item->>'amount')::bigint, 0) * 100, b.item->>'source',
  COALESCE((b.item->>'manual')::boolean, false), COALESCE((b.item->>'amountUnfilled')::boolean, false),
  COALESCE((b.item->>'coveredByCard')::boolean, false), COALESCE((b.item->>'autoDebit')::boolean, false),
  b.item->>'scheduleId', (b.item->>'attachmentId')::uuid,
  b.item->'original'->>'title', b.item->'original'->>'month',
  NULLIF(b.item->'original'->>'due', '')::date,
  CASE WHEN b.item->'original'->>'amount' IS NULL THEN NULL ELSE (b.item->'original'->>'amount')::bigint * 100 END,
  NULLIF(b.item->>'paidOn', '')::date, NULLIF(b.item->>'voidedOn', '')::timestamptz,
  b.pos - 1
FROM ledgers l, jsonb_array_elements(COALESCE(l.data->'bills', '[]'::jsonb)) WITH ORDINALITY AS b(item, pos)
ON CONFLICT (id) DO NOTHING;

INSERT INTO drafts (id, household_id, title, month, due, amount_cents, source, manual, amount_unfilled,
  covered_by_card, auto_debit, schedule_id, attachment_id,
  original_title, original_month, original_due, original_amount_cents, position)
SELECT d.item->>'id', l.id, d.item->>'title', d.item->>'month', NULLIF(d.item->>'due', '')::date,
  COALESCE((d.item->>'amount')::bigint, 0) * 100, d.item->>'source',
  COALESCE((d.item->>'manual')::boolean, false), COALESCE((d.item->>'amountUnfilled')::boolean, false),
  COALESCE((d.item->>'coveredByCard')::boolean, false), COALESCE((d.item->>'autoDebit')::boolean, false),
  d.item->>'scheduleId', (d.item->>'attachmentId')::uuid,
  d.item->'original'->>'title', d.item->'original'->>'month',
  NULLIF(d.item->'original'->>'due', '')::date,
  CASE WHEN d.item->'original'->>'amount' IS NULL THEN NULL ELSE (d.item->'original'->>'amount')::bigint * 100 END,
  d.pos - 1
FROM ledgers l, jsonb_array_elements(COALESCE(l.data->'drafts', '[]'::jsonb)) WITH ORDINALITY AS d(item, pos)
ON CONFLICT (id) DO NOTHING;

INSERT INTO draft_rows (id, household_id, draft_id, row_date, label, amount_cents, kind, position)
SELECT r.item->>'id', l.id, d.item->>'id', (r.item->>'date')::date, r.item->>'label',
  COALESCE((r.item->>'amount')::bigint, 0) * 100, r.item->>'kind', r.pos - 1
FROM ledgers l,
  jsonb_array_elements(COALESCE(l.data->'drafts', '[]'::jsonb)) AS d(item),
  jsonb_array_elements(COALESCE(d.item->'rows', '[]'::jsonb)) WITH ORDINALITY AS r(item, pos)
ON CONFLICT (household_id, id) DO NOTHING;

INSERT INTO entries (id, household_id, entry_date, label, amount_cents, kind, position)
SELECT e.item->>'id', l.id, (e.item->>'date')::date, e.item->>'label',
  COALESCE((e.item->>'amount')::bigint, 0) * 100, e.item->>'kind', e.pos - 1
FROM ledgers l, jsonb_array_elements(COALESCE(l.data->'entries', '[]'::jsonb)) WITH ORDINALITY AS e(item, pos)
ON CONFLICT (household_id, id) DO NOTHING;

INSERT INTO investments (household_id, month, amount_cents, dividends_cents)
SELECT l.id, inv.month,
  CASE WHEN inv.value->>'amount' IS NULL THEN NULL ELSE (inv.value->>'amount')::bigint * 100 END,
  CASE WHEN inv.value->>'dividends' IS NULL THEN NULL ELSE (inv.value->>'dividends')::bigint * 100 END
FROM ledgers l, jsonb_each(COALESCE(l.data->'investments', '{}'::jsonb)) AS inv(month, value)
ON CONFLICT (household_id, month) DO NOTHING;

INSERT INTO salary_receipts (household_id, month, received_on)
SELECT l.id, rec.month, (rec.value #>> '{}')::date
FROM ledgers l, jsonb_each(COALESCE(l.data->'salaryReceipts', '{}'::jsonb)) AS rec(month, value)
ON CONFLICT (household_id, month) DO NOTHING;

INSERT INTO completed_months (household_id, month, completed)
SELECT l.id, cm.month, (cm.value)::text::boolean
FROM ledgers l, jsonb_each(COALESCE(l.data->'completedMonths', '{}'::jsonb)) AS cm(month, value)
ON CONFLICT (household_id, month) DO NOTHING;

-- --------------------------------------------------------------------------
-- §D 核對查詢（遷移前後各跑一次；全部須一致，任一不符即停下來檢查）
-- D1 各表筆數 vs JSONB 內筆數
-- --------------------------------------------------------------------------
SELECT 'households' AS t, count(*) FROM households
UNION ALL SELECT 'bills', count(*) FROM bills
UNION ALL SELECT 'drafts', count(*) FROM drafts
UNION ALL SELECT 'draft_rows', count(*) FROM draft_rows
UNION ALL SELECT 'schedules', count(*) FROM schedules
UNION ALL SELECT 'entries', count(*) FROM entries
UNION ALL SELECT 'investments', count(*) FROM investments
UNION ALL SELECT 'salary_receipts', count(*) FROM salary_receipts
UNION ALL SELECT 'completed_months', count(*) FROM completed_months
UNION ALL SELECT 'ledger_events', count(*) FROM ledger_events
UNION ALL SELECT 'attachments', count(*) FROM attachments;
-- JSONB 原始筆數（對照用）：
SELECT 'jsonb_bills' AS t, count(*) FROM ledgers, jsonb_array_elements(data->'bills')
UNION ALL SELECT 'jsonb_drafts', count(*) FROM ledgers, jsonb_array_elements(COALESCE(data->'drafts', '[]'::jsonb))
UNION ALL SELECT 'jsonb_schedules', count(*) FROM ledgers, jsonb_array_elements(COALESCE(data->'schedules', '[]'::jsonb))
UNION ALL SELECT 'jsonb_entries', count(*) FROM ledgers, jsonb_array_elements(COALESCE(data->'entries', '[]'::jsonb));

-- D2 五筆卡費逐筆比對（金額以元顯示；預期：玉山 2026-10 19,058 未繳、
-- 台新 2026-11 11,766 已繳 2026-11-17、永豐 2026-11 25,770 已繳 2026-11-27、
-- 華南 2026-11 0、台新 2026-12 16,010 未到）
SELECT title, month, amount_cents / 100 AS amount_nt, due, paid_on,
  voided_on IS NOT NULL AS voided
FROM bills WHERE source = 'card' ORDER BY month, title;

-- D3 每月卡費合計：新表 vs JSONB（兩邊數字必須相同）
SELECT month, (sum(amount_cents) / 100)::bigint AS total_nt FROM bills WHERE source = 'card' GROUP BY month ORDER BY month;
SELECT b->>'month' AS month, sum((b->>'amount')::bigint) AS total_nt
FROM ledgers, jsonb_array_elements(data->'bills') AS b WHERE b->>'source' = 'card' GROUP BY 1 ORDER BY 1;

-- D4 版本連續性：households.version 必須等於舊 ledgers.version
SELECT h.id, h.version AS households_version, l.version AS ledgers_version,
  h.current_month, h.salary_cents / 100 AS salary_nt, h.synced
FROM households h JOIN ledgers l ON l.id = h.id;

-- D5 孤兒檢查：以下三條必須都回傳 0 筆
SELECT count(*) AS orphan_schedule_bills FROM bills WHERE schedule_id IS NOT NULL AND schedule_id NOT IN (SELECT id FROM schedules);
SELECT count(*) AS orphan_schedule_drafts FROM drafts WHERE schedule_id IS NOT NULL AND schedule_id NOT IN (SELECT id FROM schedules);
SELECT count(*) AS orphan_attachment_bills FROM bills WHERE attachment_id IS NOT NULL AND attachment_id NOT IN (SELECT id FROM attachments);
SELECT count(*) AS orphan_attachment_drafts FROM drafts WHERE attachment_id IS NOT NULL AND attachment_id NOT IN (SELECT id FROM attachments);

-- D6 新表金額總和 vs JSONB 金額總和（含非卡費帳單；作廢帳單兩邊都要算進去比）
SELECT (sum(amount_cents) / 100)::bigint AS bills_total_nt FROM bills;
SELECT sum((b->>'amount')::bigint) AS bills_total_nt FROM ledgers, jsonb_array_elements(data->'bills') AS b;
