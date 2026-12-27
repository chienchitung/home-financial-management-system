import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import type { Bill, Draft, Entry, Schedule, Snapshot } from './model';
import { SCHEMA_SQL } from './db-schema';
import { attachment as fileAttachment, attachmentError, attachmentTypes, checkAttachment, saveAttachment as saveFileAttachment } from './attachments';
import { apply, directory, orphanedAttachment, emptyLedger, LedgerError, mutate as mutateFile, present, read as readFile } from './store';
import { autoSettleCandidates, needsPayment, shiftMonth, taipeiToday } from './summary';
import type { AssetData } from './assets';
import { applyCashSpend, type CashflowData } from './cashflow';
import { decryptSecret, encryptSecret, keyHint, type GeminiSettings } from './settings';
import { DEFAULT_GEMINI_MODEL } from './gemini';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Storage selection:
 * - "postgres": DATABASE_URL is set (Neon in production, any Postgres locally).
 * - "file": local JSON under LEDGER_DATA_DIR / .ledger-data (one computer, no database).
 * - "unavailable": on Vercel without DATABASE_URL; local files are not durable there.
 */
export type StorageMode = 'postgres' | 'file' | 'unavailable';
export function storageMode(env: Record<string, string | undefined> = process.env): StorageMode {
  if (env.DATABASE_URL?.trim()) return 'postgres';
  return env.VERCEL ? 'unavailable' : 'file';
}
export class StorageUnavailable extends Error { constructor() { super('尚未設定資料庫，暫時無法讀取帳本。'); } }

export const ledgerId = () => process.env.LEDGER_ID?.trim() || 'household';
/** Erasing a ledger is for automated tests only and must be switched on explicitly. */
export const resetAllowed = () => process.env.LEDGER_ALLOW_RESET === '1';
export { emptyLedger };

/** When LEDGER_DEFAULT_SALARY is set it is authoritative, so it can be configured after the ledger exists. */
function withConfiguredSalary(data: Snapshot) {
  const configured = process.env.LEDGER_DEFAULT_SALARY?.trim();
  const salary = Number(configured);
  return configured && Number.isSafeInteger(salary) && salary >= 0 ? { ...data, salary } : data;
}

// ---------------------------------------------------------------------------
// Normalized Postgres storage (v0.27). Amounts are stored as integer cents
// (NT$ 1 = 100) in bigint columns and converted at this boundary only; all
// business rules in lib/store.ts and lib/summary.ts still work in integer
// NT$. pg returns bigint as a string for plain SELECTs and as a JSON number
// for the to_jsonb load below, so every cents value is parsed once here
// with Number() (exact below 2^53; the largest stored value is
// 999,999,999 NT$ = 99,999,999,900 cents).
// ---------------------------------------------------------------------------
const toCents = (nt: number | null | undefined): number | null =>
  nt === null || nt === undefined ? null : nt * 100;
const fromCents = (cents: string | number | null | undefined): number | null =>
  cents === null || cents === undefined ? null : Number(cents) / 100;
const fromCentsRequired = (cents: string | number | null | undefined): number =>
  Number(cents ?? 0) / 100;
/** pg returns date columns as Date objects (midnight UTC); format back to YYYY-MM-DD. */
const toDateString = (value: Date | string | null | undefined): string | undefined => {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.slice(0, 10);
};
const toIsoString = (value: Date | string | null | undefined): string | undefined => {
  if (value === null || value === undefined) return undefined;
  // Normalise through Date so a JSON "+00:00" string becomes the same "Z" form pg Date values produced.
  return new Date(value).toISOString();
};

type HouseholdRow = { current_month: string; salary_cents: string | number; synced: boolean; version: number };
type BillRow = {
  id: string; title: string; month: string; due: Date | string; amount_cents: string | number; source: string;
  manual: boolean; amount_unfilled: boolean; covered_by_card: boolean; auto_debit: boolean;
  schedule_id: string | null; attachment_id: string | null;
  original_title: string | null; original_month: string | null; original_due: Date | string | null; original_amount_cents: string | number | null;
  paid_on: Date | string | null; voided_on: Date | string | null;
};
type DraftRow = Omit<BillRow, 'paid_on' | 'voided_on'>;
type DraftRowRow = { id: string; draft_id: string; row_date: Date | string; label: string; amount_cents: string | number; kind: string };
type ScheduleRow = {
  id: string; title: string; source: string; start_month: string; end_month: string | null;
  interval: number; due_day: number; auto_debit: boolean; covered_by_card: boolean;
};
type EntryRow = { id: string; entry_date: Date | string; label: string; amount_cents: string | number; kind: string };

function toOriginal(row: { original_title: string | null; original_month: string | null; original_due: Date | string | null; original_amount_cents: string | number | null }) {
  if (row.original_title === null && row.original_month === null && row.original_due === null && row.original_amount_cents === null) return undefined;
  return {
    title: row.original_title ?? '',
    month: row.original_month ?? '',
    due: toDateString(row.original_due) ?? '',
    amount: fromCentsRequired(row.original_amount_cents),
  };
}
function toBill(row: BillRow): Bill {
  return {
    id: row.id, title: row.title, month: row.month, due: toDateString(row.due) ?? '',
    amount: fromCentsRequired(row.amount_cents), source: row.source as Bill['source'],
    ...(row.manual ? { manual: true } : {}),
    ...(row.amount_unfilled ? { amountUnfilled: true } : {}),
    ...(row.covered_by_card ? { coveredByCard: true } : {}),
    ...(row.auto_debit ? { autoDebit: true } : {}),
    ...(row.schedule_id ? { scheduleId: row.schedule_id } : {}),
    ...(row.attachment_id ? { attachmentId: row.attachment_id } : {}),
    ...(() => { const original = toOriginal(row); return original ? { original } : {}; })(),
    ...(row.paid_on ? { paidOn: toDateString(row.paid_on) } : {}),
    ...(row.voided_on ? { voidedOn: toIsoString(row.voided_on) } : {}),
  };
}
function toDraft(row: DraftRow, rows: Entry[]): Draft {
  return {
    id: row.id, title: row.title, month: row.month, due: toDateString(row.due) ?? '',
    amount: fromCentsRequired(row.amount_cents), source: row.source as Draft['source'],
    ...(row.manual ? { manual: true } : {}),
    ...(row.amount_unfilled ? { amountUnfilled: true } : {}),
    ...(row.covered_by_card ? { coveredByCard: true } : {}),
    ...(row.auto_debit ? { autoDebit: true } : {}),
    ...(row.schedule_id ? { scheduleId: row.schedule_id } : {}),
    ...(row.attachment_id ? { attachmentId: row.attachment_id } : {}),
    ...(() => { const original = toOriginal(row); return original ? { original } : {}; })(),
    ...(rows.length ? { rows } : {}),
  };
}

/** Assemble the in-memory Snapshot document from the normalized tables.
 * One round trip: a single UNION ALL returns every row as a JSONB payload
 * (to_jsonb), grouped by kind in memory. The first version ran 8 sequential
 * queries here (a pg client cannot run queries concurrently); on a slow link
 * that made every action — and every concurrent writer waiting behind the
 * household row lock — 8x slower than the old single-query document load,
 * enough to trip the pool's 10s connection timeout. Amounts arrive as JSON
 * numbers and dates as ISO strings; the converters above already accept
 * both forms, so the mapping below is unchanged. */
async function loadSnapshot(client: PoolClient, id: string): Promise<Snapshot> {
  const { rows } = await client.query<{ kind: string; row: Record<string, any> }>(
    `SELECT 'household' AS kind, to_jsonb(h) AS row FROM households h WHERE h.id = $1
     UNION ALL SELECT 'bill', to_jsonb(b) FROM bills b WHERE b.household_id = $1
     UNION ALL SELECT 'draft', to_jsonb(d) FROM drafts d WHERE d.household_id = $1
     UNION ALL SELECT 'draft_row', to_jsonb(r) FROM draft_rows r WHERE r.household_id = $1
     UNION ALL SELECT 'schedule', to_jsonb(s) FROM schedules s WHERE s.household_id = $1
     UNION ALL SELECT 'entry', to_jsonb(e) FROM entries e WHERE e.household_id = $1
     UNION ALL SELECT 'investment', to_jsonb(i) FROM investments i WHERE i.household_id = $1
     UNION ALL SELECT 'receipt', to_jsonb(sr) FROM salary_receipts sr WHERE sr.household_id = $1
     UNION ALL SELECT 'completed', to_jsonb(c) FROM completed_months c WHERE c.household_id = $1`,
    [id]);
  const byKind = new Map<string, Record<string, any>[]>();
  for (const { kind, row } of rows) {
    const list = byKind.get(kind) ?? [];
    list.push(row);
    byKind.set(kind, list);
  }
  const household = byKind.get('household')?.[0] as HouseholdRow | undefined;
  if (!household) throw new Error('找不到帳本。');
  const byPosition = (a: Record<string, any>, b: Record<string, any>) =>
    (a.position - b.position) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const bills = ((byKind.get('bill') ?? []).sort(byPosition) as unknown) as BillRow[];
  const drafts = ((byKind.get('draft') ?? []).sort(byPosition) as unknown) as DraftRow[];
  const draftRows = ((byKind.get('draft_row') ?? []).sort((a, b) =>
    (a.draft_id < b.draft_id ? -1 : a.draft_id > b.draft_id ? 1 : 0) || byPosition(a, b)) as unknown) as DraftRowRow[];
  const schedules = ((byKind.get('schedule') ?? []).sort(byPosition) as unknown) as ScheduleRow[];
  const entries = ((byKind.get('entry') ?? []).sort(byPosition) as unknown) as EntryRow[];
  const investments = byKind.get('investment') ?? [];
  const receipts = byKind.get('receipt') ?? [];
  const completed = byKind.get('completed') ?? [];
  const rowsByDraft = new Map<string, Entry[]>();
  for (const row of draftRows) {
    const list = rowsByDraft.get(row.draft_id) ?? [];
    list.push({ id: row.id, date: toDateString(row.row_date) ?? '', label: row.label, amount: fromCentsRequired(row.amount_cents), kind: row.kind as Entry['kind'] });
    rowsByDraft.set(row.draft_id, list);
  }
  const data: Snapshot = {
    month: household.current_month,
    salary: fromCentsRequired(household.salary_cents),
    synced: household.synced,
    drafts: drafts.map(row => toDraft(row, rowsByDraft.get(row.id) ?? [])),
    bills: bills.map(toBill),
    entries: entries.map(row => ({ id: row.id, date: toDateString(row.entry_date) ?? '', label: row.label, amount: fromCentsRequired(row.amount_cents), kind: row.kind as Entry['kind'] })),
    schedules: schedules.map(row => ({
      id: row.id, title: row.title, source: row.source as Schedule['source'],
      startMonth: row.start_month, ...(row.end_month ? { endMonth: row.end_month } : {}),
      interval: row.interval as Schedule['interval'], dueDay: row.due_day,
      autoDebit: row.auto_debit, coveredByCard: row.covered_by_card,
    })),
  };
  if (investments.length) {
    data.investments = Object.fromEntries(investments.map(row => [row.month, { amount: fromCents(row.amount_cents), dividends: fromCents(row.dividends_cents) }]));
  }
  if (receipts.length) {
    data.salaryReceipts = Object.fromEntries(receipts.map(row => [row.month, toDateString(row.received_on) ?? '']));
  }
  if (completed.length) {
    data.completedMonths = Object.fromEntries(completed.map(row => [row.month, row.completed]));
  }
  return data;
}

/**
 * Persist a whole Snapshot back to the normalized tables — but only the
 * difference. The caller passes the snapshot that was loaded before apply()
 * (`before`) and the result of apply() (`after`); rows are compared in
 * memory, so an action only writes the rows it actually added, changed or
 * removed. Unchanged rows are not touched at all (their version does not
 * bump), and a typical action costs ~12 statements instead of ~35: the
 * household update, one batched multi-row upsert per changed table, one
 * delete per table that lost rows, plus the event row. That keeps each
 * action fast enough that concurrent writers still fit inside the pool's
 * 10s connection timeout even on a slow link — the old whole-document
 * rewrite was one UPDATE, so the normalized version must not turn every
 * small edit into dozens of round trips.
 * Callers run this inside the same transaction that holds the household
 * row lock, so a failed apply rolls everything back.
 */
function diffRows<T>(before: T[], after: T[], key: (item: T) => string, row: (item: T, index: number) => unknown[]) {
  const beforeJson = new Map(before.map((item, index) => [key(item), JSON.stringify(row(item, index))]));
  const upsertRows: unknown[][] = [];
  const afterKeys = new Set<string>();
  after.forEach((item, index) => {
    const k = key(item);
    afterKeys.add(k);
    const r = row(item, index);
    if (beforeJson.get(k) !== JSON.stringify(r)) upsertRows.push(r);
  });
  return { upsertRows, removedKeys: [...beforeJson.keys()].filter(k => !afterKeys.has(k)) };
}

async function upsertMany(client: PoolClient, table: string, columns: string[], rows: unknown[][], conflict: string, setCols: string[]) {
  if (!rows.length) return;
  const width = columns.length;
  const tuples = rows.map((_, r) =>
    `(${Array.from({ length: width }, (_, c) => `$${r * width + c + 1}`).join(', ')})`).join(', ');
  await client.query(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples}
     ON CONFLICT (${conflict}) DO UPDATE SET ${setCols.map(c => `${c} = EXCLUDED.${c}`).join(', ')},
       version = ${table}.version + 1, updated_at = now()`,
    rows.flat());
}

async function deleteRows(client: PoolClient, table: string, householdId: string, keys: string[], keyCol = 'id') {
  if (!keys.length) return;
  await client.query(`DELETE FROM ${table} WHERE household_id = $1 AND ${keyCol} = ANY($2)`, [householdId, keys]);
}

async function saveSnapshot(client: PoolClient, id: string, before: Snapshot, data: Snapshot, version: number, actor?: string) {
  await client.query(
    'UPDATE households SET current_month = $2, salary_cents = $3, synced = $4, version = $5, updated_at = now(), updated_by = $6 WHERE id = $1',
    [id, data.month, toCents(data.salary), data.synced, version, actor ?? null]);
  // Schedules first: bills and drafts reference them.
  const scheduleRow = (item: Schedule, index: number) => [item.id, id, item.title, item.source, item.startMonth, item.endMonth ?? null, item.interval, item.dueDay, item.autoDebit, item.coveredByCard, index];
  const schedules = diffRows(before.schedules ?? [], data.schedules ?? [], item => item.id, scheduleRow);
  await upsertMany(client, 'schedules',
    ['id', 'household_id', 'title', 'source', 'start_month', 'end_month', 'interval', 'due_day', 'auto_debit', 'covered_by_card', 'position'],
    schedules.upsertRows, 'id',
    ['title', 'source', 'start_month', 'end_month', 'interval', 'due_day', 'auto_debit', 'covered_by_card', 'position']);
  await deleteRows(client, 'schedules', id, schedules.removedKeys);
  const billRow = (item: Bill | Draft, index: number, extra: unknown[]) => {
    const original = item.original;
    return [item.id, id, item.title, item.month, item.due || null, toCents(item.amount), item.source,
      item.manual === true, item.amountUnfilled === true, item.coveredByCard === true, item.autoDebit === true,
      item.scheduleId || null, item.attachmentId || null,
      original?.title ?? null, original?.month ?? null, original?.due || null,
      original ? toCents(original.amount) : null, index, ...extra];
  };
  const billCols = ['id', 'household_id', 'title', 'month', 'due', 'amount_cents', 'source', 'manual', 'amount_unfilled',
    'covered_by_card', 'auto_debit', 'schedule_id', 'attachment_id',
    'original_title', 'original_month', 'original_due', 'original_amount_cents', 'position'];
  const billSet = ['title', 'month', 'due', 'amount_cents', 'source', 'manual', 'amount_unfilled', 'covered_by_card',
    'auto_debit', 'schedule_id', 'attachment_id', 'original_title', 'original_month', 'original_due',
    'original_amount_cents', 'position'];
  const bills = diffRows(before.bills, data.bills, item => item.id,
    (item, index) => billRow(item, index, [item.paidOn ?? null, item.voidedOn ?? null]));
  await upsertMany(client, 'bills', [...billCols, 'paid_on', 'voided_on'], bills.upsertRows, 'id', [...billSet, 'paid_on', 'voided_on']);
  await deleteRows(client, 'bills', id, bills.removedKeys);
  const drafts = diffRows(before.drafts, data.drafts, item => item.id, (item, index) => billRow(item, index, []));
  await upsertMany(client, 'drafts', billCols, drafts.upsertRows, 'id', billSet);
  await deleteRows(client, 'drafts', id, drafts.removedKeys);
  // Draft rows are diffed across all drafts; rows of a deleted draft are
  // already gone via CASCADE, so their delete is a harmless no-op.
  const beforeRows = (before.drafts ?? []).flatMap(draft => (draft.rows ?? []).map(row => ({ draft, row })));
  const afterRows = (data.drafts ?? []).flatMap(draft => (draft.rows ?? []).map(row => ({ draft, row })));
  const draftRowValues = ({ draft, row }: { draft: Draft; row: Entry }, index: number) =>
    [row.id, id, draft.id, row.date, row.label, toCents(row.amount), row.kind, index];
  const rowsDiff = diffRows(beforeRows, afterRows, ({ row }) => row.id, draftRowValues);
  await upsertMany(client, 'draft_rows',
    ['id', 'household_id', 'draft_id', 'row_date', 'label', 'amount_cents', 'kind', 'position'],
    rowsDiff.upsertRows, 'household_id, id', ['draft_id', 'row_date', 'label', 'amount_cents', 'kind', 'position']);
  await deleteRows(client, 'draft_rows', id, rowsDiff.removedKeys);
  const entries = diffRows(before.entries, data.entries, item => item.id,
    (item, index) => [item.id, id, item.date, item.label, toCents(item.amount), item.kind, index]);
  await upsertMany(client, 'entries',
    ['id', 'household_id', 'entry_date', 'label', 'amount_cents', 'kind', 'position'],
    entries.upsertRows, 'household_id, id', ['entry_date', 'label', 'amount_cents', 'kind', 'position']);
  await deleteRows(client, 'entries', id, entries.removedKeys);
  const monthDiff = <T>(beforeMap: Record<string, T> | undefined, afterMap: Record<string, T> | undefined, row: (month: string, value: T) => unknown[]) => {
    const beforeEntries = Object.entries(beforeMap ?? {});
    const afterEntries = Object.entries(afterMap ?? {});
    return diffRows(beforeEntries, afterEntries, ([month]) => month, ([month, value]) => row(month, value));
  };
  const investments = monthDiff(before.investments, data.investments,
    (month, value) => [id, month, toCents(value.amount), toCents(value.dividends)]);
  await upsertMany(client, 'investments', ['household_id', 'month', 'amount_cents', 'dividends_cents'],
    investments.upsertRows, 'household_id, month', ['amount_cents', 'dividends_cents']);
  await deleteRows(client, 'investments', id, investments.removedKeys, 'month');
  const receipts = monthDiff(before.salaryReceipts, data.salaryReceipts,
    (month, receivedOn) => [id, month, receivedOn]);
  await upsertMany(client, 'salary_receipts', ['household_id', 'month', 'received_on'],
    receipts.upsertRows, 'household_id, month', ['received_on']);
  await deleteRows(client, 'salary_receipts', id, receipts.removedKeys, 'month');
  const completed = monthDiff(before.completedMonths, data.completedMonths,
    (month, value) => [id, month, value]);
  await upsertMany(client, 'completed_months', ['household_id', 'month', 'completed'],
    completed.upsertRows, 'household_id, month', ['completed']);
  await deleteRows(client, 'completed_months', id, completed.removedKeys, 'month');
}

const globalForDb = globalThis as unknown as { ledgerPool?: Pool; ledgerSchema?: Promise<void> };
function pool() {
  globalForDb.ledgerPool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
  return globalForDb.ledgerPool;
}
async function ready() {
  globalForDb.ledgerSchema ??= (async () => {
    const client = await pool().connect();
    try {
      // Serialise first-time setup across concurrent cold starts. A transaction-scoped lock is required:
      // Neon's pooler (transaction mode) may run separate statements on different server connections,
      // so a session lock could be taken on one and never released.
      await client.query('BEGIN');
      try {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['ledger-schema']);
        await client.query(SCHEMA_SQL);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    } finally { client.release(); }
  })().catch(error => { globalForDb.ledgerSchema = undefined; throw error; });
  return globalForDb.ledgerSchema;
}
/** The shared pool once the schema is ready (Postgres mode only). */
export async function database() { await ready(); return pool(); }
/**
 * Create the household row (and the legacy ledgers anchor row, which
 * ledger_events and attachments still reference) when they do not exist yet.
 * The legacy row keeps the empty seed document; new code never reads it.
 */
async function ensureHousehold(id: string) {
  const seed = emptyLedger();
  await pool().query(
    `INSERT INTO households (id, current_month, salary_cents, synced) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [id, seed.month, toCents(seed.salary), seed.synced]);
  await pool().query(
    'INSERT INTO ledgers (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
    [id, JSON.stringify(seed)]);
}

/**
 * Bank debits that pay auto-debit bills: an account withdrawal of exactly the bill's amount
 * within a week of its due date (closest first). Only statements imported into the database count.
 */
async function debitMatches(data: Snapshot): Promise<Record<string, string>> {
  const bills = data.bills.filter(bill => needsPayment(bill) && bill.autoDebit && bill.due);
  if (!bills.length) return {};
  const exists = await pool().query<{ t: string | null }>("SELECT to_regclass('bank_transactions')::text AS t");
  if (!exists.rows[0]?.t) return {};
  const { rows } = await pool().query<{ id: string; day: string }>(
    `SELECT DISTINCT ON (b.id) b.id, to_char(t.txn_date, 'YYYY-MM-DD') AS day
     FROM jsonb_to_recordset($1::jsonb) AS b(id text, amount numeric, due date)
     JOIN bank_transactions t ON t.statement_type = 'account' AND t.amount = -b.amount
       AND t.txn_date BETWEEN b.due - 7 AND b.due + 7
     ORDER BY b.id, abs(t.txn_date - b.due), t.txn_date`,
    [JSON.stringify(bills.map(bill => ({ id: bill.id, amount: bill.amount, due: bill.due })))]);
  return Object.fromEntries(rows.map(row => [row.id, row.day]));
}

export async function loadLedger() {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  if (mode === 'file') {
    const stored = readFile();
    if (autoSettleCandidates(stored, taipeiToday()).length) return present(mutateFile({ action: 'auto_settle' }));
    return present(stored);
  }
  const loaded = await loadPostgres();
  const matches = await debitMatches(loaded);
  if (autoSettleCandidates(loaded, taipeiToday(), matches).length) return runAction({ action: 'auto_settle', matches }, 'auto-settle');
  return present(withConfiguredSalary(loaded));
}

async function loadPostgres(): Promise<Snapshot> {
  await ready(); const id = ledgerId(); await ensureHousehold(id);
  const client = await pool().connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const data = await loadSnapshot(client, id);
    await client.query('COMMIT');
    return data;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

/**
 * Monthly income and spending from imported statements. The views are created
 * and maintained in the database (their rules hold private account details);
 * a database without them reports `available: false` instead of failing.
 */
export async function loadCashflow(): Promise<CashflowData> {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  // Statements are only imported into the database; local files have none.
  if (mode === 'file') return { available: false, months: [], oneoff: [] };
  const exists = await pool().query<{ monthly: string | null; oneoff: string | null; income: string | null; balances: string | null; cash_income: string | null; daily_groups: string | null; cash_spend: string | null }>(
    "SELECT to_regclass('cashflow_monthly')::text AS monthly, to_regclass('cashflow_oneoff')::text AS oneoff, to_regclass('cashflow_income_oneoff')::text AS income, to_regclass('asset_balances')::text AS balances, to_regclass('cash_income')::text AS cash_income, to_regclass('cashflow_daily_groups')::text AS daily_groups, to_regclass('cash_spend')::text AS cash_spend");
  if (!exists.rows[0]?.monthly) return { available: false, months: [], oneoff: [] };
  const months = await pool().query(
    `SELECT month, salary, other_income, invest_income, onetime_income, daily_spend, oneoff_spend, invested, complete,
      to_jsonb(cashflow_monthly)->>'bought' AS bought, to_jsonb(cashflow_monthly)->>'dca' AS dca FROM cashflow_monthly ORDER BY month`);
  const oneoff = exists.rows[0].oneoff
    ? await pool().query('SELECT month, label, amount FROM cashflow_oneoff ORDER BY month, label')
    : { rows: [] };
  const income = exists.rows[0].income
    ? await pool().query('SELECT month, label, amount FROM cashflow_income_oneoff ORDER BY month, label')
    : { rows: [] };
  // Bank balances at the latest month end that has any, for the emergency-fund figure.
  const cash = exists.rows[0].balances
    ? await pool().query<{ month: string; amount: string }>(
      "SELECT month, sum(amount_twd)::text AS amount FROM asset_balances WHERE kind = 'bank' AND month = (SELECT max(month) FROM asset_balances WHERE kind = 'bank') GROUP BY month")
    : { rows: [] };
  const cashIncome = exists.rows[0].cash_income
    ? await pool().query<{ id: string; month: string; label: string; amount: string }>(
      'SELECT id, month, label, amount FROM cash_income WHERE ledger_id = $1 ORDER BY month DESC, created_at DESC', [ledgerId()])
    : { rows: [] };
  const dailyGroups = exists.rows[0].daily_groups
    ? await pool().query('SELECT month, label, amount FROM cashflow_daily_groups ORDER BY month, label')
    : { rows: [] };
  const cashSpend = exists.rows[0].cash_spend
    ? await pool().query<{ id: string; month: string; label: string; amount: string; from_bank: boolean }>(
      'SELECT id, month, label, amount, from_bank FROM cash_spend WHERE ledger_id = $1 ORDER BY month DESC, created_at DESC', [ledgerId()])
    : { rows: [] };
  return applyCashSpend({
    available: true,
    dailyGroups: dailyGroups.rows.map(row => ({ month: row.month, label: row.label, amount: Number(row.amount) })),
    cashIncome: cashIncome.rows.map(row => ({ id: row.id, month: row.month, label: row.label, amount: Number(row.amount) })),
    ...(cash.rows[0] ? { cash: { month: cash.rows[0].month, amount: Number(cash.rows[0].amount) } } : {}),
    months: months.rows.map(row => ({ month: row.month, salary: Number(row.salary), otherIncome: Number(row.other_income),
      investIncome: Number(row.invest_income), onetimeIncome: Number(row.onetime_income), dailySpend: Number(row.daily_spend),
      oneoffSpend: Number(row.oneoff_spend), invested: Number(row.invested), complete: row.complete === true,
      ...(row.bought != null && row.dca != null ? { bought: Number(row.bought), dca: Number(row.dca) } : {}) })),
    oneoff: oneoff.rows.map(row => ({ month: row.month, label: row.label, amount: Number(row.amount) })),
    incomeOneoff: income.rows.map(row => ({ month: row.month, label: row.label, amount: Number(row.amount) })),
  }, cashSpend.rows.map(row => ({ id: row.id, month: row.month, label: row.label, amount: Number(row.amount), fromBank: row.from_bank })));
}

/** Records a large purchase paid in cash; see CashSpend in lib/cashflow.ts for how it is counted. */
export async function addCashSpend(input: { month: string; label: string; amount: number; fromBank: boolean }) {
  if (storageMode() !== 'postgres') throw new LedgerError('現金支出只能記在雲端資料庫。');
  await ready();
  const { rows } = await pool().query<{ id: string }>(
    'INSERT INTO cash_spend (ledger_id, month, label, amount, from_bank) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [ledgerId(), input.month, input.label, input.amount, input.fromBank]);
  return rows[0].id;
}

export async function deleteCashSpend(id: string) {
  if (storageMode() !== 'postgres') throw new LedgerError('現金支出只能記在雲端資料庫。');
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new LedgerError('找不到這筆現金支出。');
  await ready();
  const { rowCount } = await pool().query('DELETE FROM cash_spend WHERE id = $1 AND ledger_id = $2', [id, ledgerId()]);
  if (!rowCount) throw new LedgerError('找不到這筆現金支出。');
}

/** Records income received in cash. The cash-flow views count it as one-time income of that month. */
export async function addCashIncome(input: { month: string; label: string; amount: number }) {
  if (storageMode() !== 'postgres') throw new LedgerError('現金收入只能記在雲端資料庫。');
  await ready();
  const { rows } = await pool().query<{ id: string }>(
    'INSERT INTO cash_income (ledger_id, month, label, amount) VALUES ($1, $2, $3, $4) RETURNING id',
    [ledgerId(), input.month, input.label, input.amount]);
  return rows[0].id;
}

export async function deleteCashIncome(id: string) {
  if (storageMode() !== 'postgres') throw new LedgerError('現金收入只能記在雲端資料庫。');
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new LedgerError('找不到這筆現金收入。');
  await ready();
  const { rowCount } = await pool().query('DELETE FROM cash_income WHERE id = $1 AND ledger_id = $2', [id, ledgerId()]);
  if (!rowCount) throw new LedgerError('找不到這筆現金收入。');
}

export async function loadAssets(): Promise<AssetData> {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  // Balances come only from imported statements, which live in the database.
  if (mode === 'file') return { available: false, rows: [], rates: [] };
  const exists = await pool().query<{ view: string | null; rates: string | null; holdings: string | null }>(
    "SELECT to_regclass('asset_balances')::text AS view, to_regclass('fx_rates')::text AS rates, to_regclass('securities_holdings')::text AS holdings");
  if (!exists.rows[0]?.view) return { available: false, rows: [], rates: [] };
  const rows = await pool().query(
    "SELECT month, kind, institution, label, currency, amount, amount_twd, to_char(as_of, 'YYYY-MM-DD') AS as_of FROM asset_balances ORDER BY month, institution, label");
  const rates = exists.rows[0].rates
    ? await pool().query("SELECT currency, rate, to_char(as_of, 'YYYY-MM-DD') AS as_of FROM fx_rates ORDER BY currency")
    : { rows: [] };
  const holdings = exists.rows[0].holdings
    ? await pool().query(`SELECT statement_month, to_char(as_of, 'YYYY-MM-DD') AS as_of, broker, market, symbol, name, currency,
        shares, total_cost, market_value, unrealized_pl, cum_dividends, to_jsonb(securities_holdings)->>'dividends_since' AS dividends_since FROM securities_holdings ORDER BY statement_month, broker, market, symbol`)
    : { rows: [] };
  return {
    available: rows.rows.length > 0,
    holdings: holdings.rows.map(row => ({ month: row.statement_month, asOf: row.as_of, broker: row.broker, market: row.market,
      symbol: row.symbol, name: row.name, currency: row.currency, shares: Number(row.shares), cost: row.total_cost === null ? null : Number(row.total_cost),
      value: Number(row.market_value ?? 0), gain: row.unrealized_pl === null ? null : Number(row.unrealized_pl), dividends: row.cum_dividends === null ? null : Number(row.cum_dividends),
      ...(row.dividends_since ? { dividendsSince: String(row.dividends_since).slice(0, 10) } : {}) })),
    rows: rows.rows.map(row => ({ month: row.month, kind: row.kind, institution: row.institution, label: row.label, currency: row.currency,
      amount: Number(row.amount), amountTwd: Number(row.amount_twd), asOf: row.as_of })),
    rates: rates.rows.map(row => ({ currency: row.currency, rate: Number(row.rate), asOf: row.as_of })),
  };
}

export async function runAction(input: Record<string, unknown>, actor?: string) {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  if (input.action === 'reset' && !resetAllowed()) throw new LedgerError('正式帳本不能重設。');
  if (mode === 'file') return present(mutateFile(input));
  await ready(); const id = ledgerId(); await ensureHousehold(id);
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ version: number }>('SELECT version FROM households WHERE id = $1 FOR UPDATE', [id]);
    let known = false;
    if (input.action === 'photo_draft' && typeof input.attachmentId === 'string' && /^[a-f0-9-]{36}$/.test(input.attachmentId)) {
      known = (await client.query('SELECT 1 FROM attachments WHERE id = $1 AND ledger_id = $2', [input.attachmentId, id])).rowCount === 1;
    }
    const stored = await loadSnapshot(client, id);
    // Deep-copy before apply(): apply() mutates the snapshot in place
    // (drafts.push, bills.push, ...), and withConfiguredSalary is only a
    // shallow copy, so without this the diff in saveSnapshot would compare
    // the mutated snapshot against itself and write nothing.
    const data = apply(withConfiguredSalary(JSON.parse(JSON.stringify(stored)) as Snapshot), input, { attachmentExists: () => known });
    const version = rows[0].version + 1;
    await saveSnapshot(client, id, stored, data, version, actor);
    const orphan = orphanedAttachment(stored, input, data);
    if (orphan) await client.query('DELETE FROM attachments WHERE id = $1 AND ledger_id = $2', [orphan, id]);
    await client.query('INSERT INTO ledger_events (ledger_id, action, actor, version) VALUES ($1, $2, $3, $4)', [id, String(input.action), actor ?? null, version]);
    await client.query('COMMIT');
    return present(data);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

export async function storeAttachment(file: File) {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  if (mode === 'file') return saveFileAttachment(file);
  checkAttachment(file);
  await ready(); const id = ledgerId(); await ensureHousehold(id);
  const attachmentId = randomUUID();
  await pool().query('INSERT INTO attachments (id, ledger_id, name, type, bytes) VALUES ($1, $2, $3, $4, $5)',
    [attachmentId, id, file.name.slice(0, 255), file.type, Buffer.from(await file.arrayBuffer())]);
  return attachmentId;
}

export async function loadAttachment(attachmentId: string): Promise<{ name: string; type: string; bytes: Buffer }> {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  if (mode === 'file') return fileAttachment(attachmentId);
  if (!/^[a-f0-9-]{36}$/.test(attachmentId)) throw attachmentError();
  await ready();
  const { rows } = await pool().query<{ name: string; type: string; bytes: Buffer }>(
    'SELECT name, type, bytes FROM attachments WHERE id = $1 AND ledger_id = $2', [attachmentId, ledgerId()]);
  if (!rows[0] || !attachmentTypes.includes(rows[0].type)) throw attachmentError();
  return rows[0];
}

// ---------------------------------------------------------------------------
// Settings saved from the settings page (per ledger). Secrets are encrypted
// before storage and never leave the server; the page only sees a hint.
// ---------------------------------------------------------------------------
const settingsFile = () => join(directory, 'settings.json');
export async function readSettings(): Promise<Record<string, string>> {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  if (mode === 'file') return existsSync(settingsFile()) ? JSON.parse(readFileSync(settingsFile(), 'utf8')) : {};
  await ready();
  const { rows } = await pool().query<{ name: string; value: string }>('SELECT name, value FROM app_settings WHERE ledger_id = $1', [ledgerId()]);
  return Object.fromEntries(rows.map(row => [row.name, row.value]));
}
export async function writeSettings(changes: Record<string, string | null>) {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  if (mode === 'file') {
    const current = await readSettings();
    for (const [name, value] of Object.entries(changes)) { if (value === null) delete current[name]; else current[name] = value; }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(settingsFile(), JSON.stringify(current, null, 2), { mode: 0o600 }); chmodSync(settingsFile(), 0o600);
    return;
  }
  await ready();
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) await pool().query('DELETE FROM app_settings WHERE ledger_id = $1 AND name = $2', [ledgerId(), name]);
    else await pool().query(`INSERT INTO app_settings (ledger_id, name, value) VALUES ($1, $2, $3)
      ON CONFLICT (ledger_id, name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [ledgerId(), name, value]);
  }
}

/** The key and model used to read bills: a key saved on the settings page wins over GEMINI_API_KEY. */
export async function geminiConfig(): Promise<{ apiKey?: string; model: string; settings: GeminiSettings }> {
  const saved = await readSettings();
  const model = saved.gemini_model || process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  if (saved.gemini_api_key) {
    const apiKey = decryptSecret(saved.gemini_api_key);
    if (apiKey) return { apiKey, model, settings: { source: 'settings', hint: keyHint(apiKey), model } };
    const fallback = process.env.GEMINI_API_KEY?.trim();
    return { apiKey: fallback || undefined, model, settings: { source: fallback ? 'environment' : 'none', hint: fallback ? keyHint(fallback) : undefined, model, unreadable: true } };
  }
  const fromEnv = process.env.GEMINI_API_KEY?.trim();
  if (fromEnv) return { apiKey: fromEnv, model, settings: { source: 'environment', hint: keyHint(fromEnv), model } };
  return { model, settings: { source: 'none', model } };
}

export async function saveGeminiSettings(changes: { apiKey?: string | null; model?: string | null }) {
  const update: Record<string, string | null> = {};
  if (changes.apiKey !== undefined) update.gemini_api_key = changes.apiKey === null ? null : encryptSecret(changes.apiKey);
  if (changes.model !== undefined) update.gemini_model = changes.model;
  await writeSettings(update);
}

/** Maps an error to an HTTP response: fixable input → 400, missing storage → 503, anything else → 500 (logged). */
export function errorResponse(error: unknown, context: string, fallback = '儲存失敗，請稍後再試；輸入內容仍保留。') {
  if (error instanceof LedgerError) return Response.json({ error: error.message }, { status: 400 });
  if (error instanceof StorageUnavailable) return Response.json({ error: error.message }, { status: 503 });
  console.error(context, error);
  return Response.json({ error: fallback }, { status: 500 });
}
