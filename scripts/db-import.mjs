// Copies the local demo ledger (ledger.json + attachments) into Postgres/Neon.
// Usage: npm run db:import [-- --force]  (reads DATABASE_URL / LEDGER_ID from the environment, .env or .env.local)
// Without --force it refuses to overwrite a ledger that already has changes.
// Writes the normalized tables (v0.27); amounts are stored as integer cents.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { SCHEMA_SQL } from '../lib/db-schema.ts';

const url = process.env.DATABASE_URL;
if (!url) { console.error('請先在 .env.local 或環境變數設定 DATABASE_URL。'); process.exit(1); }
const force = process.argv.includes('--force');
const directory = process.env.DEMO_DATA_DIR || join(process.cwd(), '.demo-data');
const ledgerId = process.env.LEDGER_ID?.trim() || 'household';
const source = join(directory, 'ledger.json');
if (!existsSync(source)) { console.error(`找不到 ${source}。`); process.exit(1); }
const data = JSON.parse(readFileSync(source, 'utf8'));
if (!Array.isArray(data.bills) || !Array.isArray(data.drafts)) { console.error('ledger.json 格式不符。'); process.exit(1); }

const types = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const folder = join(directory, 'attachments');
const attachments = existsSync(folder) ? readdirSync(folder).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).flatMap(name => {
  const id = name.slice(0, -5); const meta = JSON.parse(readFileSync(join(folder, name), 'utf8'));
  if (!types.includes(meta.type) || !existsSync(join(folder, id))) return [];
  return [{ id, name: String(meta.name).slice(0, 255), type: meta.type, bytes: readFileSync(join(folder, id)) }];
}) : [];

const toCents = (amount) => amount === null || amount === undefined ? null : amount * 100;
const bool = (value) => value === true;

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(SCHEMA_SQL);
  await client.query('BEGIN');
  const existing = await client.query('SELECT version FROM households WHERE id = $1 FOR UPDATE', [ledgerId]);
  if (existing.rowCount && existing.rows[0].version > 1 && !force) {
    throw new Error(`雲端帳本「${ledgerId}」已有 ${existing.rows[0].version - 1} 次修改，未覆寫。確定要以本機資料取代時請加 --force。`);
  }
  const { rows } = await client.query(
    `INSERT INTO households (id, current_month, salary_cents, synced, version, updated_by)
     VALUES ($1, $2, $3, $4, 2, 'import')
     ON CONFLICT (id) DO UPDATE SET current_month = EXCLUDED.current_month, salary_cents = EXCLUDED.salary_cents,
       synced = EXCLUDED.synced, version = households.version + 1, updated_at = now(), updated_by = 'import'
     RETURNING version`,
    [ledgerId, data.month, toCents(data.salary ?? 0), data.synced === true]);
  const version = rows[0].version;
  // Keep the legacy anchor row (ledger_events / attachments reference it).
  await client.query('INSERT INTO ledgers (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
    [ledgerId, JSON.stringify(data)]);
  // Replace all child rows with the imported snapshot (same whole-document
  // replacement the old import did for the JSONB column).
  for (const table of ['draft_rows', 'bills', 'drafts', 'entries', 'schedules', 'investments', 'salary_receipts', 'completed_months']) {
    await client.query(`DELETE FROM ${table} WHERE household_id = $1`, [ledgerId]);
  }
  // Attachments first: bills and drafts reference them by foreign key.
  for (const file of attachments) {
    await client.query('INSERT INTO attachments (id, ledger_id, name, type, bytes) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING',
      [file.id, ledgerId, file.name, file.type, file.bytes]);
  }
  for (const [index, item] of (data.schedules ?? []).entries()) {
    await client.query(
      `INSERT INTO schedules (id, household_id, title, source, start_month, end_month, interval, due_day, auto_debit, covered_by_card, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [item.id, ledgerId, item.title, item.source, item.startMonth, item.endMonth ?? null, item.interval, item.dueDay, bool(item.autoDebit), bool(item.coveredByCard), index]);
  }
  const insertBill = async (table, item, index, paidOn, voidedOn) => {
    const original = item.original;
    const extra = table === 'bills' ? ', paid_on, voided_on' : '';
    const extraValues = table === 'bills' ? ', $19, $20' : '';
    await client.query(
      `INSERT INTO ${table} (id, household_id, title, month, due, amount_cents, source, manual, amount_unfilled,
         covered_by_card, auto_debit, schedule_id, attachment_id,
         original_title, original_month, original_due, original_amount_cents, position${extra})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18${extraValues})`,
      [item.id, ledgerId, item.title, item.month, item.due || null, toCents(item.amount ?? 0), item.source,
        bool(item.manual), bool(item.amountUnfilled), bool(item.coveredByCard), bool(item.autoDebit),
        item.scheduleId ?? null, item.attachmentId ?? null,
        original?.title ?? null, original?.month ?? null, original?.due || null,
        original ? toCents(original.amount) : null, index,
        ...(table === 'bills' ? [paidOn ?? null, voidedOn ?? null] : [])]);
  };
  for (const [index, bill] of data.bills.entries()) {
    await insertBill('bills', bill, index, bill.paidOn ?? null, bill.voidedOn ?? null);
  }
  for (const [index, draft] of data.drafts.entries()) {
    await insertBill('drafts', draft, index);
    for (const [rowIndex, row] of (draft.rows ?? []).entries()) {
      await client.query(
        `INSERT INTO draft_rows (id, household_id, draft_id, row_date, label, amount_cents, kind, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [row.id, ledgerId, draft.id, row.date, row.label, toCents(row.amount), row.kind, rowIndex]);
    }
  }
  for (const [index, entry] of (data.entries ?? []).entries()) {
    await client.query(
      `INSERT INTO entries (id, household_id, entry_date, label, amount_cents, kind, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [entry.id, ledgerId, entry.date, entry.label, toCents(entry.amount), entry.kind, index]);
  }
  for (const [month, value] of Object.entries(data.investments ?? {})) {
    await client.query(
      'INSERT INTO investments (household_id, month, amount_cents, dividends_cents) VALUES ($1, $2, $3, $4)',
      [ledgerId, month, toCents(value.amount), toCents(value.dividends)]);
  }
  for (const [month, receivedOn] of Object.entries(data.salaryReceipts ?? {})) {
    await client.query(
      'INSERT INTO salary_receipts (household_id, month, received_on) VALUES ($1, $2, $3)',
      [ledgerId, month, receivedOn]);
  }
  for (const [month, completed] of Object.entries(data.completedMonths ?? {})) {
    await client.query(
      'INSERT INTO completed_months (household_id, month, completed) VALUES ($1, $2, $3)',
      [ledgerId, month, completed]);
  }
  await client.query('INSERT INTO ledger_events (ledger_id, action, actor, version) VALUES ($1, $2, $3, $4)', [ledgerId, 'import', 'import', version]);
  await client.query('COMMIT');
  console.log(`已匯入帳本「${ledgerId}」：${data.bills.length} 份帳單、${data.drafts.length} 份草稿、${attachments.length} 張照片。`);
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  console.error(error instanceof Error ? error.message : error); process.exitCode = 1;
} finally { await client.end(); }
