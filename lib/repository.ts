import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import type { Bill, Draft, Entry, Schedule, Snapshot } from './model';
import { SCHEMA_SQL } from './db-schema';
import { attachment as fileAttachment, attachmentError, attachmentTypes, checkAttachment, saveAttachment as saveFileAttachment } from './attachments';
import { apply, LedgerError, mutate as mutateFile, present, read as readFile } from './store';
import { taipeiToday } from './summary';

/**
 * Storage selection:
 * - "postgres": DATABASE_URL is set (Neon in production, any Postgres locally).
 * - "file": local JSON under DEMO_DATA_DIR / .demo-data (local demo only).
 * - "unavailable": on Vercel without DATABASE_URL; local files are not durable there.
 */
export type StorageMode = 'postgres' | 'file' | 'unavailable';
export function storageMode(env: Record<string, string | undefined> = process.env): StorageMode {
  if (env.DATABASE_URL?.trim()) return 'postgres';
  return env.VERCEL ? 'unavailable' : 'file';
}
export class StorageUnavailable extends Error { constructor() { super('尚未設定資料庫，暫時無法讀取帳本。'); } }

const ledgerId = () => process.env.LEDGER_ID?.trim() || 'household';
/** Destructive demo reset is always allowed on local files, but only by explicit opt-in on a database. */
export const resetAllowed = () => storageMode() === 'file' || process.env.LEDGER_ALLOW_RESET === '1';

/** A real household starts empty; the default salary is private configuration, never in source. */
export function emptyLedger(env: Record<string, string | undefined> = process.env): Snapshot {
  const salary = Number(env.LEDGER_DEFAULT_SALARY ?? 0);
  return { month: taipeiToday().slice(0, 7), salary: Number.isSafeInteger(salary) && salary >= 0 ? salary : 0,
    synced: false, drafts: [], bills: [], entries: [], schedules: [] };
}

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
// NT$. pg returns bigint as a string, so every cents value is parsed once
// here with Number() (exact below 2^53; the largest stored value is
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
  if (value instanceof Date) return value.toISOString();
  return value;
};

type HouseholdRow = { current_month: string; salary_cents: string; synced: boolean; version: number };
type BillRow = {
  id: string; title: string; month: string; due: Date; amount_cents: string; source: string;
  manual: boolean; amount_unfilled: boolean; covered_by_card: boolean; auto_debit: boolean;
  schedule_id: string | null; attachment_id: string | null;
  original_title: string | null; original_month: string | null; original_due: Date | null; original_amount_cents: string | null;
  paid_on: Date | null; voided_on: Date | null;
};
type DraftRow = Omit<BillRow, 'paid_on' | 'voided_on'>;
type DraftRowRow = { id: string; draft_id: string; row_date: Date; label: string; amount_cents: string; kind: string };
type ScheduleRow = {
  id: string; title: string; source: string; start_month: string; end_month: string | null;
  interval: number; due_day: number; auto_debit: boolean; covered_by_card: boolean;
};
type EntryRow = { id: string; entry_date: Date; label: string; amount_cents: string; kind: string };

function toOriginal(row: { original_title: string | null; original_month: string | null; original_due: Date | null; original_amount_cents: string | null }) {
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

/** Assemble the in-memory Snapshot document from the normalized tables. */
async function loadSnapshot(client: PoolClient, id: string): Promise<Snapshot> {
  const household = await client.query<HouseholdRow>('SELECT current_month, salary_cents, synced, version FROM households WHERE id = $1', [id]);
  if (!household.rows[0]) throw new Error('找不到帳本。');
  const [bills, drafts, draftRows, schedules, entries, investments, receipts, completed] = await (async () => {
    // One query at a time: a single pg client does not run queries concurrently.
    const bills = await client.query<BillRow>('SELECT * FROM bills WHERE household_id = $1 ORDER BY position, id', [id]);
    const drafts = await client.query<DraftRow>('SELECT * FROM drafts WHERE household_id = $1 ORDER BY position, id', [id]);
    const draftRows = await client.query<DraftRowRow>('SELECT * FROM draft_rows WHERE household_id = $1 ORDER BY draft_id, position, id', [id]);
    const schedules = await client.query<ScheduleRow>('SELECT * FROM schedules WHERE household_id = $1 ORDER BY position, id', [id]);
    const entries = await client.query<EntryRow>('SELECT * FROM entries WHERE household_id = $1 ORDER BY position, id', [id]);
    const investments = await client.query<{ month: string; amount_cents: string | null; dividends_cents: string | null }>('SELECT month, amount_cents, dividends_cents FROM investments WHERE household_id = $1', [id]);
    const receipts = await client.query<{ month: string; received_on: Date }>('SELECT month, received_on FROM salary_receipts WHERE household_id = $1', [id]);
    const completed = await client.query<{ month: string; completed: boolean }>('SELECT month, completed FROM completed_months WHERE household_id = $1', [id]);
    return [bills, drafts, draftRows, schedules, entries, investments, receipts, completed] as const;
  })();
  const rowsByDraft = new Map<string, Entry[]>();
  for (const row of draftRows.rows) {
    const list = rowsByDraft.get(row.draft_id) ?? [];
    list.push({ id: row.id, date: toDateString(row.row_date) ?? '', label: row.label, amount: fromCentsRequired(row.amount_cents), kind: row.kind as Entry['kind'] });
    rowsByDraft.set(row.draft_id, list);
  }
  const data: Snapshot = {
    month: household.rows[0].current_month,
    salary: fromCentsRequired(household.rows[0].salary_cents),
    synced: household.rows[0].synced,
    drafts: drafts.rows.map(row => toDraft(row, rowsByDraft.get(row.id) ?? [])),
    bills: bills.rows.map(toBill),
    entries: entries.rows.map(row => ({ id: row.id, date: toDateString(row.entry_date) ?? '', label: row.label, amount: fromCentsRequired(row.amount_cents), kind: row.kind as Entry['kind'] })),
    schedules: schedules.rows.map(row => ({
      id: row.id, title: row.title, source: row.source as Schedule['source'],
      startMonth: row.start_month, ...(row.end_month ? { endMonth: row.end_month } : {}),
      interval: row.interval as Schedule['interval'], dueDay: row.due_day,
      autoDebit: row.auto_debit, coveredByCard: row.covered_by_card,
    })),
  };
  if (investments.rows.length) {
    data.investments = Object.fromEntries(investments.rows.map(row => [row.month, { amount: fromCents(row.amount_cents), dividends: fromCents(row.dividends_cents) }]));
  }
  if (receipts.rows.length) {
    data.salaryReceipts = Object.fromEntries(receipts.rows.map(row => [row.month, toDateString(row.received_on) ?? '']));
  }
  if (completed.rows.length) {
    data.completedMonths = Object.fromEntries(completed.rows.map(row => [row.month, row.completed]));
  }
  return data;
}

/**
 * Persist a whole Snapshot back to the normalized tables. Rows are upserted
 * by id (child versions only bump when content actually changes); rows no
 * longer in the snapshot are deleted. Callers run this inside the same
 * transaction that holds the household row lock, so a failed apply rolls
 * everything back — exactly like the old whole-document rewrite.
 */
async function saveSnapshot(client: PoolClient, id: string, data: Snapshot, version: number, actor?: string) {
  await client.query(
    'UPDATE households SET current_month = $2, salary_cents = $3, synced = $4, version = $5, updated_at = now(), updated_by = $6 WHERE id = $1',
    [id, data.month, toCents(data.salary), data.synced, version, actor ?? null]);
  // Schedules first: bills and drafts reference them.
  for (const [index, item] of (data.schedules ?? []).entries()) {
    await client.query(
      `INSERT INTO schedules (id, household_id, title, source, start_month, end_month, interval, due_day, auto_debit, covered_by_card, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, source = EXCLUDED.source,
         start_month = EXCLUDED.start_month, end_month = EXCLUDED.end_month, interval = EXCLUDED.interval,
         due_day = EXCLUDED.due_day, auto_debit = EXCLUDED.auto_debit, covered_by_card = EXCLUDED.covered_by_card,
         position = EXCLUDED.position, version = schedules.version + 1, updated_at = now()
       WHERE schedules.title IS DISTINCT FROM EXCLUDED.title
          OR schedules.source IS DISTINCT FROM EXCLUDED.source
          OR schedules.start_month IS DISTINCT FROM EXCLUDED.start_month
          OR schedules.end_month IS DISTINCT FROM EXCLUDED.end_month
          OR schedules.interval IS DISTINCT FROM EXCLUDED.interval
          OR schedules.due_day IS DISTINCT FROM EXCLUDED.due_day
          OR schedules.auto_debit IS DISTINCT FROM EXCLUDED.auto_debit
          OR schedules.covered_by_card IS DISTINCT FROM EXCLUDED.covered_by_card
          OR schedules.position IS DISTINCT FROM EXCLUDED.position`,
      [item.id, id, item.title, item.source, item.startMonth, item.endMonth ?? null, item.interval, item.dueDay, item.autoDebit, item.coveredByCard, index]);
  }
  await client.query('DELETE FROM schedules WHERE household_id = $1 AND NOT (id = ANY($2))',
    [id, (data.schedules ?? []).map(item => item.id)]);
  const upsertBill = async (table: 'bills' | 'drafts', item: Bill | Draft, index: number, extraCols: string[], extraParams: unknown[]) => {
    const original = item.original;
    const extraColsSql = extraCols.map(name => `, ${name}`).join('');
    const extraValsSql = extraCols.map((_, i) => `, $${19 + i}`).join('');
    const extraSetSql = extraCols.map(name => `, ${name} = EXCLUDED.${name}`).join('');
    const extraWhereSql = extraCols.map(name => `OR ${table}.${name} IS DISTINCT FROM EXCLUDED.${name}`).join('\n          ');
    await client.query(
      `INSERT INTO ${table} (id, household_id, title, month, due, amount_cents, source, manual, amount_unfilled,
         covered_by_card, auto_debit, schedule_id, attachment_id,
         original_title, original_month, original_due, original_amount_cents, position${extraColsSql})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18${extraValsSql})
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, month = EXCLUDED.month, due = EXCLUDED.due,
         amount_cents = EXCLUDED.amount_cents, source = EXCLUDED.source, manual = EXCLUDED.manual,
         amount_unfilled = EXCLUDED.amount_unfilled, covered_by_card = EXCLUDED.covered_by_card,
         auto_debit = EXCLUDED.auto_debit, schedule_id = EXCLUDED.schedule_id, attachment_id = EXCLUDED.attachment_id,
         original_title = EXCLUDED.original_title, original_month = EXCLUDED.original_month,
         original_due = EXCLUDED.original_due, original_amount_cents = EXCLUDED.original_amount_cents,
         position = EXCLUDED.position${extraSetSql},
         version = ${table}.version + 1, updated_at = now()
       WHERE ${table}.title IS DISTINCT FROM EXCLUDED.title
          OR ${table}.month IS DISTINCT FROM EXCLUDED.month
          OR ${table}.due IS DISTINCT FROM EXCLUDED.due
          OR ${table}.amount_cents IS DISTINCT FROM EXCLUDED.amount_cents
          OR ${table}.source IS DISTINCT FROM EXCLUDED.source
          OR ${table}.manual IS DISTINCT FROM EXCLUDED.manual
          OR ${table}.amount_unfilled IS DISTINCT FROM EXCLUDED.amount_unfilled
          OR ${table}.covered_by_card IS DISTINCT FROM EXCLUDED.covered_by_card
          OR ${table}.auto_debit IS DISTINCT FROM EXCLUDED.auto_debit
          OR ${table}.schedule_id IS DISTINCT FROM EXCLUDED.schedule_id
          OR ${table}.attachment_id IS DISTINCT FROM EXCLUDED.attachment_id
          OR ${table}.original_title IS DISTINCT FROM EXCLUDED.original_title
          OR ${table}.original_month IS DISTINCT FROM EXCLUDED.original_month
          OR ${table}.original_due IS DISTINCT FROM EXCLUDED.original_due
          OR ${table}.original_amount_cents IS DISTINCT FROM EXCLUDED.original_amount_cents
          OR ${table}.position IS DISTINCT FROM EXCLUDED.position
          ${extraWhereSql}`,
      [item.id, id, item.title, item.month, item.due || null, toCents(item.amount), item.source,
        item.manual === true, item.amountUnfilled === true, item.coveredByCard === true, item.autoDebit === true,
        item.scheduleId ?? null, item.attachmentId ?? null,
        original?.title ?? null, original?.month ?? null, original?.due || null,
        original ? toCents(original.amount) : null, index, ...extraParams]);
  };
  for (const [index, bill] of data.bills.entries()) {
    await upsertBill('bills', bill, index, ['paid_on', 'voided_on'], [bill.paidOn ?? null, bill.voidedOn ?? null]);
  }
  await client.query('DELETE FROM bills WHERE household_id = $1 AND NOT (id = ANY($2))',
    [id, data.bills.map(item => item.id)]);
  for (const [index, draft] of data.drafts.entries()) {
    await upsertBill('drafts', draft, index, [], []);
    const rows = draft.rows ?? [];
    for (const [rowIndex, row] of rows.entries()) {
      await client.query(
        `INSERT INTO draft_rows (id, household_id, draft_id, row_date, label, amount_cents, kind, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET draft_id = EXCLUDED.draft_id, row_date = EXCLUDED.row_date,
           label = EXCLUDED.label, amount_cents = EXCLUDED.amount_cents, kind = EXCLUDED.kind,
           position = EXCLUDED.position, version = draft_rows.version + 1, updated_at = now()
         WHERE draft_rows.draft_id IS DISTINCT FROM EXCLUDED.draft_id
            OR draft_rows.row_date IS DISTINCT FROM EXCLUDED.row_date
            OR draft_rows.label IS DISTINCT FROM EXCLUDED.label
            OR draft_rows.amount_cents IS DISTINCT FROM EXCLUDED.amount_cents
            OR draft_rows.kind IS DISTINCT FROM EXCLUDED.kind
            OR draft_rows.position IS DISTINCT FROM EXCLUDED.position`,
        [row.id, id, draft.id, row.date, row.label, toCents(row.amount), row.kind, rowIndex]);
    }
    await client.query('DELETE FROM draft_rows WHERE draft_id = $1 AND NOT (id = ANY($2))',
      [draft.id, rows.map(row => row.id)]);
  }
  await client.query('DELETE FROM drafts WHERE household_id = $1 AND NOT (id = ANY($2))',
    [id, data.drafts.map(item => item.id)]);
  // Drafts deleted above cascade to their rows; also clear rows of drafts that are gone.
  await client.query('DELETE FROM draft_rows WHERE household_id = $1 AND draft_id NOT IN (SELECT id FROM drafts WHERE household_id = $1)', [id]);
  for (const [index, entry] of data.entries.entries()) {
    await client.query(
      `INSERT INTO entries (id, household_id, entry_date, label, amount_cents, kind, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET entry_date = EXCLUDED.entry_date, label = EXCLUDED.label,
         amount_cents = EXCLUDED.amount_cents, kind = EXCLUDED.kind, position = EXCLUDED.position,
         version = entries.version + 1, updated_at = now()
       WHERE entries.entry_date IS DISTINCT FROM EXCLUDED.entry_date
          OR entries.label IS DISTINCT FROM EXCLUDED.label
          OR entries.amount_cents IS DISTINCT FROM EXCLUDED.amount_cents
          OR entries.kind IS DISTINCT FROM EXCLUDED.kind
          OR entries.position IS DISTINCT FROM EXCLUDED.position`,
      [entry.id, id, entry.date, entry.label, toCents(entry.amount), entry.kind, index]);
  }
  await client.query('DELETE FROM entries WHERE household_id = $1 AND NOT (id = ANY($2))',
    [id, data.entries.map(item => item.id)]);
  const upsertMonthMap = async (table: 'investments' | 'salary_receipts' | 'completed_months', month: string, params: unknown[], setSql: string, whereSql: string) => {
    await client.query(
      `INSERT INTO ${table} (household_id, month, ${table === 'investments' ? 'amount_cents, dividends_cents' : table === 'salary_receipts' ? 'received_on' : 'completed'})
       VALUES ($1, $2, ${params.map((_, i) => `$${3 + i}`).join(', ')})
       ON CONFLICT (household_id, month) DO UPDATE SET ${setSql},
         version = ${table}.version + 1, updated_at = now()
       WHERE ${whereSql}`,
      [id, month, ...params]);
  };
  for (const [month, value] of Object.entries(data.investments ?? {})) {
    await upsertMonthMap('investments', month, [toCents(value.amount), toCents(value.dividends)],
      'amount_cents = EXCLUDED.amount_cents, dividends_cents = EXCLUDED.dividends_cents',
      'investments.amount_cents IS DISTINCT FROM EXCLUDED.amount_cents OR investments.dividends_cents IS DISTINCT FROM EXCLUDED.dividends_cents');
  }
  await client.query('DELETE FROM investments WHERE household_id = $1 AND NOT (month = ANY($2))',
    [id, Object.keys(data.investments ?? {})]);
  for (const [month, receivedOn] of Object.entries(data.salaryReceipts ?? {})) {
    await upsertMonthMap('salary_receipts', month, [receivedOn],
      'received_on = EXCLUDED.received_on',
      'salary_receipts.received_on IS DISTINCT FROM EXCLUDED.received_on');
  }
  await client.query('DELETE FROM salary_receipts WHERE household_id = $1 AND NOT (month = ANY($2))',
    [id, Object.keys(data.salaryReceipts ?? {})]);
  for (const [month, completed] of Object.entries(data.completedMonths ?? {})) {
    await upsertMonthMap('completed_months', month, [completed],
      'completed = EXCLUDED.completed',
      'completed_months.completed IS DISTINCT FROM EXCLUDED.completed');
  }
  await client.query('DELETE FROM completed_months WHERE household_id = $1 AND NOT (month = ANY($2))',
    [id, Object.keys(data.completedMonths ?? {})]);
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

export async function loadLedger() {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  if (mode === 'file') return present(readFile());
  await ready(); const id = ledgerId(); await ensureHousehold(id);
  const client = await pool().connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const data = await loadSnapshot(client, id);
    await client.query('COMMIT');
    return present(withConfiguredSalary(data));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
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
    if (input.action === 'paper' && typeof input.attachmentId === 'string' && /^[a-f0-9-]{36}$/.test(input.attachmentId)) {
      known = (await client.query('SELECT 1 FROM attachments WHERE id = $1 AND ledger_id = $2', [input.attachmentId, id])).rowCount === 1;
    }
    const data = apply(withConfiguredSalary(await loadSnapshot(client, id)), input, { attachmentExists: () => known });
    const version = rows[0].version + 1;
    await saveSnapshot(client, id, data, version, actor);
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

/** Maps an error to an HTTP response: fixable input → 400, missing storage → 503, anything else → 500 (logged). */
export function errorResponse(error: unknown, context: string, fallback = '儲存失敗，請稍後再試；輸入內容仍保留。') {
  if (error instanceof LedgerError) return Response.json({ error: error.message }, { status: 400 });
  if (error instanceof StorageUnavailable) return Response.json({ error: error.message }, { status: 503 });
  console.error(context, error);
  return Response.json({ error: fallback }, { status: 500 });
}
