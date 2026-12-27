// Postgres (Neon) schema. Kept free of imports so scripts/db-import.ts can load it directly with Node.
//
// Storage model (v0.27): the ledger is stored as normalized rows, one row per
// bill / draft / schedule / entry, plus one row per household per month for
// investments, salary receipts and completion flags. See docs/data-architecture.md.
//
// Amounts are integer cents (NT$ 1 = 100), stored as bigint: the largest
// allowed amount (999,999,999 NT$) is 99,999,999,900 cents, which does not
// fit in a 32-bit integer. The repository converts at the boundary; all
// business rules still work in integer NT$ (see lib/store.ts, lib/summary.ts).
//
// The legacy `ledgers` table is kept untouched as a frozen backup of the
// pre-migration JSONB document (see scripts/migrate-to-normalized-schema.sql).
// New code never reads or writes ledgers.data. ledger_events and attachments
// still reference ledgers(id), which remains the household identity anchor.
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS households (
  id text PRIMARY KEY,
  current_month text NOT NULL CHECK (current_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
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
  start_month text NOT NULL CHECK (start_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
  end_month text CHECK (end_month IS NULL OR end_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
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
  month text NOT NULL CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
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
  original_month text CHECK (original_month IS NULL OR original_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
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
-- One live card statement per bank per month: a repeated import of the same
-- card bill is rejected by the database, not just by application checks.
CREATE UNIQUE INDEX IF NOT EXISTS bills_card_unique_idx ON bills (household_id, month, title)
  WHERE source = 'card' AND voided_on IS NULL;
CREATE TABLE IF NOT EXISTS drafts (
  id text PRIMARY KEY,
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title text NOT NULL,
  month text NOT NULL CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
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
  original_month text CHECK (original_month IS NULL OR original_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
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
-- Entry and draft-row ids are only unique within a household: the salary action uses the fixed id
-- 'salary-<month>', so every household has a row with that id. Databases created before this change keyed
-- both tables by id alone, which made one household's save overwrite another's row; rekey them here.
-- Idempotent: it only acts while the primary key is not yet (household_id, id). ready() runs this under
-- an advisory lock, so concurrent cold starts do not race.
DO $$
DECLARE
  target text;
  pk text;
BEGIN
  FOREACH target IN ARRAY ARRAY['entries', 'draft_rows'] LOOP
    SELECT c.conname INTO pk FROM pg_constraint c
    WHERE c.conrelid = to_regclass(target) AND c.contype = 'p'
      AND (SELECT array_agg(a.attname::text ORDER BY array_position(c.conkey, a.attnum))
           FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey))
          IS DISTINCT FROM ARRAY['household_id', 'id'];
    IF pk IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I, ADD PRIMARY KEY (household_id, id)', target, pk);
    END IF;
  END LOOP;
END
$$;
CREATE TABLE IF NOT EXISTS investments (
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  month text NOT NULL CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
  amount_cents bigint CHECK (amount_cents IS NULL OR amount_cents >= 0),
  dividends_cents bigint CHECK (dividends_cents IS NULL OR dividends_cents >= 0),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, month)
);
CREATE TABLE IF NOT EXISTS salary_receipts (
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  month text NOT NULL CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
  received_on date NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, month)
);
CREATE TABLE IF NOT EXISTS completed_months (
  household_id text NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  month text NOT NULL CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
  completed boolean NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, month)
);
-- Per-ledger settings such as the bill-reading API key (stored encrypted, see lib/settings.ts).
CREATE TABLE IF NOT EXISTS app_settings (
  ledger_id text NOT NULL,
  name text NOT NULL,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ledger_id, name)
);
-- Imported statement lines (bank accounts, credit and debit cards). The cash-flow views that classify
-- them hold private rules and are maintained in the database, not here.
CREATE TABLE IF NOT EXISTS bank_transactions (
  id bigserial PRIMARY KEY,
  txn_date date NOT NULL,
  post_date date,
  bank text NOT NULL,
  statement_type text NOT NULL,
  statement_month text NOT NULL,
  account text NOT NULL DEFAULT '',
  currency text NOT NULL DEFAULT 'TWD',
  description text NOT NULL,
  memo text NOT NULL DEFAULT '',
  amount numeric NOT NULL,
  balance numeric,
  foreign_currency text,
  foreign_amount numeric,
  kind text NOT NULL DEFAULT 'normal',
  source_file text NOT NULL,
  source_seq integer NOT NULL,
  parse_note text NOT NULL DEFAULT '',
  imported_at timestamptz NOT NULL DEFAULT now()
);
-- Income received in cash, which no statement shows (a speaker's fee, say). Counted as one-time income.
CREATE TABLE IF NOT EXISTS cash_income (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ledger_id text NOT NULL,
  month text NOT NULL CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
  amount bigint NOT NULL CHECK (amount > 0 AND amount <= 999999999),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_income_ledger_idx ON cash_income (ledger_id, month);
-- Large purchases paid in cash. from_bank: paid with withdrawn cash, already in daily spending, so only reclassified.
CREATE TABLE IF NOT EXISTS cash_spend (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ledger_id text NOT NULL,
  month text NOT NULL CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
  amount bigint NOT NULL CHECK (amount > 0 AND amount <= 999999999),
  from_bank boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_spend_ledger_idx ON cash_spend (ledger_id, month);
-- Statement PDFs sent from Google Drive, read by Gemini and waiting for the user to confirm.
CREATE TABLE IF NOT EXISTS statement_imports (
  id uuid PRIMARY KEY,
  ledger_id text NOT NULL,
  drive_file_id text,
  name text NOT NULL,
  sha256 text NOT NULL,
  bytes bytea NOT NULL,
  status text NOT NULL CHECK (status IN ('received', 'parsed', 'failed', 'imported', 'skipped')),
  statement jsonb,
  checks jsonb,
  note text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  decided_by text
);
CREATE UNIQUE INDEX IF NOT EXISTS statement_imports_file_idx ON statement_imports (ledger_id, sha256);
CREATE INDEX IF NOT EXISTS statement_imports_drive_idx ON statement_imports (ledger_id, drive_file_id);
-- Where a statement imported before PDFs were kept lives in Google Drive, by file name.
CREATE TABLE IF NOT EXISTS statement_files (
  ledger_id text NOT NULL,
  name text NOT NULL,
  drive_file_id text NOT NULL,
  PRIMARY KEY (ledger_id, name)
);
-- Reading views: amounts shown in NT$ for humans browsing Neon Tables.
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
`;
