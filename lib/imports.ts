import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { GeminiError, readStatementPdf } from './gemini';
import { database, geminiConfig, ledgerId, readSettings, runAction, storageMode, StorageUnavailable, writeSettings } from './repository';
import { cardBill, checkStatement, hintFromName, normalizeStatement, notStatement, STATEMENT_PROMPT, STATEMENT_SCHEMA, StatementError, toDate, toTransactionRows, type Statement, type StatementCheck } from './statements';
import { LedgerError } from './store';

/**
 * Statement PDFs arrive from a Google Apps Script in the user's Drive (authenticated by a sync key),
 * are read by Gemini, and wait as "待確認" until the user imports or skips them on the overview.
 */
const MAX_PDF_BYTES = 4 * 1024 * 1024;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function requireDatabase() {
  const mode = storageMode();
  if (mode === 'unavailable') throw new StorageUnavailable();
  if (mode === 'file') throw new LedgerError('自動匯入對帳單需要雲端資料庫（DATABASE_URL）。');
}

// --- Sync key --------------------------------------------------------------
/** Creates a new sync key (replacing any earlier one). Only its hash is stored; the key is shown once. */
export async function createSyncKey() {
  requireDatabase();
  const key = 'hl_' + randomBytes(24).toString('base64url');
  await writeSettings({ sync_key_hash: hash(key), sync_key_created: new Date().toISOString(), sync_last_seen: null });
  return key;
}
export async function revokeSyncKey() { requireDatabase(); await writeSettings({ sync_key_hash: null, sync_key_created: null, sync_last_seen: null }); }
export async function syncStatus() {
  if (storageMode() !== 'postgres') return { available: false as const };
  const settings = await readSettings();
  return { available: true as const, configured: !!settings.sync_key_hash, created: settings.sync_key_created, lastSeen: settings.sync_last_seen };
}
/** Checks "Authorization: Bearer <key>" against the stored hash and records when the script last called. */
export async function verifySyncKey(request: Request) {
  if (storageMode() !== 'postgres') return false;
  const key = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!key) return false;
  const stored = (await readSettings()).sync_key_hash;
  if (!stored) return false;
  const ok = timingSafeEqual(Buffer.from(hash(key), 'hex'), Buffer.from(stored, 'hex'));
  if (ok) await writeSettings({ sync_last_seen: new Date().toISOString() });
  return ok;
}

// --- Receiving files -------------------------------------------------------
async function existingTables() {
  const db = await database();
  const { rows } = await db.query<{ name: string }>(
    "SELECT unnest(ARRAY['securities_transactions','securities_holdings']) AS name INTERSECT SELECT relname::text FROM pg_class WHERE relkind IN ('r','v') AND relnamespace = 'public'::regnamespace");
  return rows.map(row => row.name);
}

/** Old card statements whose PDF is asked for per sync; the script stops itself before Apps Script's time limit. */
const ARCHIVE_PER_SYNC = 200;
const IMPORTED_CARD_FILES = "SELECT source_file FROM bank_transactions WHERE statement_type = 'credit_card'";

/**
 * Of the files the script sees in Drive, the ones the ledger does not have yet (by Drive id, or by name for earlier
 * imports), plus a few card statements imported before PDFs were kept, so a bill can open its statement in the ledger.
 */
export async function filesToUpload(files: { id: string; name: string }[]) {
  requireDatabase();
  const clean = files.filter(file => typeof file?.id === 'string' && typeof file?.name === 'string' && !notStatement(file.name)).slice(0, 2000);
  if (!clean.length) return { upload: [], archive: [] };
  const db = await database();
  const extra = (await existingTables()).map(table => `UNION SELECT source_file FROM ${table}`).join(' ');
  const { rows } = await db.query<{ id: string; archive: boolean }>(
    `WITH kept AS (SELECT drive_file_id AS key FROM statement_imports WHERE ledger_id = $2 AND drive_file_id IS NOT NULL
       UNION SELECT name FROM statement_imports WHERE ledger_id = $2 AND status IN ('imported', 'skipped')),
     imported AS (SELECT source_file AS name FROM bank_transactions ${extra}),
     cards AS (${IMPORTED_CARD_FILES})
     SELECT f.id, EXISTS (SELECT 1 FROM cards WHERE cards.source_file = f.name) AS archive
     FROM jsonb_to_recordset($1::jsonb) AS f(id text, name text)
     WHERE NOT EXISTS (SELECT 1 FROM kept WHERE kept.key = f.id OR kept.key = f.name)
       AND (NOT EXISTS (SELECT 1 FROM imported WHERE imported.name = f.name) OR EXISTS (SELECT 1 FROM cards WHERE cards.source_file = f.name))`,
    [JSON.stringify(clean.map(file => ({ id: file.id, name: file.name }))), ledgerId()]);
  // Archive copies are not read, so the script need not pace them; it is told which ones they are.
  const archive = rows.filter(row => row.archive).slice(0, ARCHIVE_PER_SYNC).map(row => row.id);
  return { upload: [...rows.filter(row => !row.archive).map(row => row.id), ...archive], archive };
}

/** Stores one PDF. Returns the import id and whether it still needs reading. */
export async function receiveFile(file: File, driveFileId: string | null, fileName?: string | null) {
  requireDatabase();
  if (file.size > MAX_PDF_BYTES) throw new LedgerError('PDF 超過 4 MB，請手動處理。');
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new LedgerError('只接受 PDF 檔案。');
  const name = (fileName?.trim() || file.name || 'statement.pdf').slice(0, 255);
  const db = await database();
  const sha = hash(bytes);
  const existing = await db.query<{ id: string; status: string }>('SELECT id, status FROM statement_imports WHERE ledger_id = $1 AND sha256 = $2', [ledgerId(), sha]);
  if (existing.rows[0]) {
    if (driveFileId) await db.query('UPDATE statement_imports SET drive_file_id = $1 WHERE id = $2 AND drive_file_id IS NULL', [driveFileId, existing.rows[0].id]);
    return { id: existing.rows[0].id, needsReading: false };
  }
  // A card statement whose lines were imported before PDFs were kept: keep the file only, without reading it again.
  const archived = await db.query(`${IMPORTED_CARD_FILES} AND source_file = $1 LIMIT 1`, [name]);
  if (archived.rowCount) {
    const id = randomUUID();
    await db.query(`INSERT INTO statement_imports (id, ledger_id, drive_file_id, name, sha256, bytes, status, note)
      VALUES ($1, $2, $3, $4, $5, $6, 'imported', '先前已匯入明細，補存原檔')`, [id, ledgerId(), driveFileId, name, sha, bytes]);
    return { id, needsReading: false };
  }
  // Password-protected PDFs and brokerage statements cannot be imported; say so instead of sending them to Gemini.
  const encrypted = /\/Encrypt\s/.test(bytes.toString('latin1'));
  const securities = hintFromName(name).statementType === 'securities';
  const id = randomUUID();
  await db.query(`INSERT INTO statement_imports (id, ledger_id, drive_file_id, name, sha256, bytes, status, error)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, ledgerId(), driveFileId, name, sha, bytes, encrypted || securities ? 'failed' : 'received',
      encrypted ? '這份 PDF 有密碼保護，無法讀取。請在 Drive 放一份沒有密碼的版本，或略過。'
        : securities ? '證券對帳單目前無法自動匯入，請略過或手動整理。' : null]);
  return { id, needsReading: !encrypted && !securities };
}

// --- Reading ---------------------------------------------------------------
type Queryable = { query: Awaited<ReturnType<typeof database>>['query'] };
const BANK_KEY = "regexp_replace(bank, '(商業)?銀行$', '')";

/**
 * Finds lines of this statement that the ledger already has from another file of the same bank
 * (same amount within three days), e.g. a monthly statement covered by an earlier full-year export.
 */
async function overlap(db: Queryable, statement: Statement) {
  const { rows } = await db.query<{ month_count: string; month_files: string | null; matched: string; files: string | null; bank: string | null }>(
    `WITH lines AS (SELECT * FROM jsonb_to_recordset($4::jsonb) AS r(txn_date date, amount numeric))
     SELECT
       (SELECT count(*) FROM bank_transactions WHERE ${BANK_KEY} = regexp_replace($1, '(商業)?銀行$', '') AND statement_type = $2 AND statement_month = $3)::text AS month_count,
       (SELECT string_agg(DISTINCT source_file, '、') FROM bank_transactions WHERE ${BANK_KEY} = regexp_replace($1, '(商業)?銀行$', '') AND statement_type = $2 AND statement_month = $3) AS month_files,
       (SELECT count(*) FROM lines l WHERE EXISTS (SELECT 1 FROM bank_transactions b WHERE ${BANK_KEY.replace('bank', 'b.bank')} = regexp_replace($1, '(商業)?銀行$', '')
          AND b.statement_type = $2 AND abs(b.amount) = abs(l.amount) AND b.txn_date BETWEEN l.txn_date - 3 AND l.txn_date + 3))::text AS matched,
       (SELECT string_agg(DISTINCT b.source_file, '、') FROM lines l JOIN bank_transactions b ON ${BANK_KEY.replace('bank', 'b.bank')} = regexp_replace($1, '(商業)?銀行$', '')
          AND b.statement_type = $2 AND abs(b.amount) = abs(l.amount) AND b.txn_date BETWEEN l.txn_date - 3 AND l.txn_date + 3) AS files,
       (SELECT bank FROM bank_transactions WHERE ${BANK_KEY} = regexp_replace($1, '(商業)?銀行$', '') GROUP BY bank ORDER BY count(*) DESC LIMIT 1) AS bank`,
    [statement.bank, statement.statementType, statement.statementMonth,
      JSON.stringify(statement.rows.map(row => ({ txn_date: row.txnDate, amount: row.amount })))]);
  const row = rows[0];
  const monthCount = Number(row?.month_count ?? 0), matched = Number(row?.matched ?? 0);
  const message = monthCount
    ? `${statement.bank} ${statement.statementMonth} 已有 ${monthCount} 筆交易（${row.month_files}），匯入會重複計算。`
    : matched && matched * 2 >= statement.rows.length
      ? `這份的 ${statement.rows.length} 筆交易中有 ${matched} 筆帳本裡已經有了（${row.files}），匯入會重複計算。`
      : undefined;
  return { message, bank: row?.bank ?? null };
}

async function duplicateCheck(statement: Statement): Promise<StatementCheck | undefined> {
  const { message } = await overlap(await database(), statement);
  return message ? { label: '重複匯入', ok: false, detail: message } : undefined;
}

/** Reads a received PDF with Gemini and stores the result for review. Never throws for reading problems. */
export async function readImport(id: string) {
  requireDatabase();
  const db = await database();
  const { rows } = await db.query<{ name: string; bytes: Buffer; status: string }>(
    'SELECT name, bytes, status FROM statement_imports WHERE id = $1 AND ledger_id = $2', [id, ledgerId()]);
  const row = rows[0];
  if (!row || row.status === 'imported' || row.status === 'skipped') return;
  const fail = (message: string) => db.query("UPDATE statement_imports SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [id, message]);
  if (/\/Encrypt\s/.test(row.bytes.toString('latin1'))) return fail('這份 PDF 有密碼保護，無法讀取。請在 Drive 放一份沒有密碼的版本，或略過。');
  const config = await geminiConfig();
  if (!config.apiKey) return fail('尚未設定 Gemini API key，請到「設定」加入後按「重新辨識」。');
  try {
    const raw = await readStatementPdf({ apiKey: config.apiKey, model: config.model, pdf: row.bytes, name: row.name,
      prompt: STATEMENT_PROMPT, schema: STATEMENT_SCHEMA, base: process.env.GEMINI_API_BASE?.trim() || undefined });
    const statement = normalizeStatement(raw, row.name);
    if (statement.statementType === 'securities' || statement.statementType === 'other') {
      return fail(statement.statementType === 'securities' ? '證券對帳單目前無法自動匯入，請略過或手動整理。' : '看不出這是銀行或信用卡對帳單，請略過。');
    }
    const checks = checkStatement(statement);
    const duplicate = await duplicateCheck(statement);
    if (duplicate) checks.unshift(duplicate);
    await db.query("UPDATE statement_imports SET status = 'parsed', statement = $2, checks = $3, error = NULL, updated_at = now() WHERE id = $1",
      [id, JSON.stringify(statement), JSON.stringify(checks)]);
  } catch (error) {
    if (error instanceof GeminiError || error instanceof StatementError) return fail(error.message);
    console.error('Statement reading failed', error);
    return fail('辨識失敗，請稍後按「重新辨識」。');
  }
}

/** Files received a while ago but never read (the background step was cut short). */
export async function unreadImports(olderThanSeconds = 120) {
  const db = await database();
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM statement_imports WHERE ledger_id = $1 AND status = 'received' AND updated_at < now() - make_interval(secs => $2) ORDER BY created_at LIMIT 1`,
    [ledgerId(), olderThanSeconds]);
  return rows.map(row => row.id);
}

// --- Review ----------------------------------------------------------------
export type ImportItem = {
  id: string; name: string; status: string; createdAt: string; error?: string; note?: string;
  /** Reading again can help (not a brokerage or password-protected file). */
  retryable: boolean;
  statement?: Statement; checks?: StatementCheck[];
  /** For a bank statement: large cash purchases already recorded for its month, paid with withdrawn cash. */
  cashRecorded?: { label: string; amount: number; recordedOn: string }[];
};
/** A purchase named for one or more withdrawals when their statement is imported. */
export type ImportPurchase = { month: string; label: string; amount: number };

/** Everything waiting for a decision, oldest first. */
export async function listImports(): Promise<{ available: boolean; items: ImportItem[] }> {
  if (storageMode() !== 'postgres') return { available: false, items: [] };
  const db = await database();
  const { rows } = await db.query(
    `SELECT id, name, status, to_char(created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') AS created_at, error, note, statement, checks
     FROM statement_imports WHERE ledger_id = $1 AND status IN ('received', 'parsed', 'failed') ORDER BY created_at`, [ledgerId()]);
  // Re-check duplicates on every load: other files may have been imported since this one was read.
  for (const row of rows) if (row.status === 'parsed' && row.statement) {
    const duplicate = await duplicateCheck(row.statement as Statement);
    row.checks = [...(duplicate ? [duplicate] : []), ...((row.checks ?? []) as StatementCheck[]).filter(check => check.label !== '重複匯入')];
  }
  const recorded = new Map<string, { label: string; amount: number; recordedOn: string }[]>();
  const months = rows.filter(row => row.status === 'parsed' && (row.statement as Statement | null)?.statementType === 'account').map(row => (row.statement as Statement).statementMonth);
  if (months.length && (await db.query("SELECT to_regclass('cash_spend') IS NOT NULL AS ok")).rows[0]?.ok) {
    const spent = await db.query<{ month: string; label: string; amount: string; recorded_on: string }>(
      `SELECT month, label, amount, to_char(created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS recorded_on FROM cash_spend
       WHERE ledger_id = $1 AND from_bank AND month = ANY($2) ORDER BY created_at`, [ledgerId(), months]);
    for (const item of spent.rows) recorded.set(item.month, [...(recorded.get(item.month) ?? []), { label: item.label, amount: Number(item.amount), recordedOn: item.recorded_on }]);
  }
  return { available: true, items: rows.map(row => ({ id: row.id, name: row.name, status: row.status, createdAt: row.created_at,
    ...(recorded.has((row.statement as Statement | null)?.statementMonth ?? '') && (row.statement as Statement).statementType === 'account'
      ? { cashRecorded: recorded.get((row.statement as Statement).statementMonth) } : {}),
    retryable: !(row.status === 'failed' && /證券|密碼|看不出這是/.test(row.error ?? '')),
    ...(row.error ? { error: row.error } : {}), ...(row.note ? { note: row.note } : {}),
    ...(row.statement ? { statement: row.statement } : {}), ...(row.checks ? { checks: row.checks } : {}) })) };
}

export async function importFile(id: string) {
  requireDatabase();
  const db = await database();
  const { rows } = await db.query<{ name: string; bytes: Buffer }>('SELECT name, bytes FROM statement_imports WHERE id = $1 AND ledger_id = $2', [id, ledgerId()]);
  if (!rows[0]) throw new LedgerError('找不到這份對帳單。');
  return rows[0];
}

/** Imports the reviewed lines (and a card statement's bill) or skips the file. */
export async function decideImport(id: string, decision: 'import' | 'skip', actor: string | null, purchases: ImportPurchase[] = []) {
  requireDatabase();
  const db = await database();
  const client = await db.connect();
  let statement: Statement | undefined;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ name: string; status: string; statement: Statement | null }>(
      'SELECT name, status, statement FROM statement_imports WHERE id = $1 AND ledger_id = $2 FOR UPDATE', [id, ledgerId()]);
    const row = rows[0];
    if (!row || !['received', 'parsed', 'failed'].includes(row.status)) throw new LedgerError('這份對帳單已處理過。');
    if (decision === 'skip') {
      await client.query("UPDATE statement_imports SET status = 'skipped', decided_by = $2, updated_at = now() WHERE id = $1", [id, actor]);
    } else {
      if (row.status !== 'parsed' || !row.statement) throw new LedgerError('這份對帳單還沒辨識完成。');
      const found = await overlap(client, row.statement);
      if (found.message) throw new LedgerError(`${found.message}請略過這份。`);
      // Keep the bank's existing spelling (e.g. 中國信託 rather than 中國信託銀行) so reports group it together.
      statement = found.bank ? { ...row.statement, bank: found.bank } : row.statement;
      const known = await client.query<{ account: string }>('SELECT DISTINCT account FROM bank_transactions WHERE bank = $1 AND statement_type = $2', [statement.bank, statement.statementType]);
      const lines = toTransactionRows(statement, known.rows.map(item => item.account));
      if (lines.length) await client.query(
        `INSERT INTO bank_transactions (txn_date, post_date, bank, statement_type, statement_month, account, currency, description, memo,
           amount, balance, foreign_currency, foreign_amount, kind, source_file, source_seq, parse_note)
         SELECT txn_date, post_date, bank, statement_type, statement_month, account, currency, description, memo,
           amount, balance, foreign_currency, foreign_amount, kind, $2, source_seq, 'gemini'
         FROM jsonb_to_recordset($1::jsonb) AS r(txn_date date, post_date date, bank text, statement_type text, statement_month text,
           account text, currency text, description text, memo text, amount numeric, balance numeric, foreign_currency text,
           foreign_amount numeric, kind text, source_seq integer)`, [JSON.stringify(lines), row.name]);
      // Withdrawals named as a purchase: the cash moves from daily to one-off spending (see CashSpend in lib/cashflow.ts).
      if (purchases.length && statement.statementType === 'account') await client.query(
        `INSERT INTO cash_spend (ledger_id, month, label, amount, from_bank)
         SELECT $1, month, label, amount, true FROM jsonb_to_recordset($2::jsonb) AS p(month text, label text, amount bigint)`,
        [ledgerId(), JSON.stringify(purchases)]);
      await client.query("UPDATE statement_imports SET status = 'imported', decided_by = $2, updated_at = now() WHERE id = $1", [id, actor]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
  const bill = statement && cardBill(statement);
  if (bill) await runAction({ action: 'statement_bill', ...bill }, actor ?? undefined);
}

export type ImportEdit = { statementMonth?: string; amountDue?: number; dueDate?: string };

/** Corrects what the model read before the statement is imported; the checks are worked out again. */
export async function editImport(id: string, edit: ImportEdit) {
  requireDatabase();
  const db = await database();
  const { rows } = await db.query<{ status: string; statement: Statement | null }>(
    'SELECT status, statement FROM statement_imports WHERE id = $1 AND ledger_id = $2', [id, ledgerId()]);
  const row = rows[0];
  if (!row) throw new LedgerError('找不到這份對帳單。');
  if (row.status !== 'parsed' || !row.statement) throw new LedgerError('這份對帳單還沒辨識完成或已處理過。');
  const statement: Statement = { ...row.statement };
  if (edit.statementMonth !== undefined) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(edit.statementMonth)) throw new LedgerError('月份格式不正確。');
    statement.statementMonth = edit.statementMonth;
  }
  if (edit.amountDue !== undefined) {
    if (!Number.isInteger(edit.amountDue) || edit.amountDue < 0 || edit.amountDue > 999_999_999) throw new LedgerError('本期應繳請填 0 以上的整數。');
    statement.amountDue = edit.amountDue;
  }
  if (edit.dueDate !== undefined) {
    const due = toDate(edit.dueDate);
    if (!due) throw new LedgerError('繳款期限格式不正確。');
    statement.dueDate = due;
  }
  await db.query('UPDATE statement_imports SET statement = $2, checks = $3, updated_at = now() WHERE id = $1',
    [id, JSON.stringify(statement), JSON.stringify(checkStatement(statement))]);
}

export async function retryImport(id: string) {
  requireDatabase();
  const db = await database();
  const { rowCount } = await db.query("UPDATE statement_imports SET status = 'received', error = NULL, updated_at = now() WHERE id = $1 AND ledger_id = $2 AND status IN ('received', 'parsed', 'failed')", [id, ledgerId()]);
  if (!rowCount) throw new LedgerError('這份對帳單已處理過。');
  await readImport(id);
}

// --- Card statement behind a bill ---------------------------------------------
export type CardStatementRow = { txnDate: string; postDate?: string; description: string; memo: string; amount: number;
  foreignCurrency?: string; foreignAmount?: number; cardPayment: boolean };
export type CardStatement = { rows: CardStatementRow[]; file?: { href: string; inDrive: boolean } };

/**
 * The imported lines of the card statement a bill came from, matched by the bill's title (「玉山信用卡」) and month,
 * and where its PDF can be opened: kept in the database, or in Google Drive for statements imported earlier.
 */
export async function cardStatement(title: string, month: string): Promise<CardStatement> {
  if (storageMode() !== 'postgres') return { rows: [] };
  const db = await database();
  const { rows } = await db.query<{ txn_date: string; post_date: string | null; description: string; memo: string | null; amount: string;
    foreign_currency: string | null; foreign_amount: string | null; kind: string; source_file: string }>(
    `SELECT to_char(txn_date, 'YYYY-MM-DD') AS txn_date, to_char(post_date, 'YYYY-MM-DD') AS post_date, description, memo, amount,
       foreign_currency, foreign_amount, kind, source_file
     FROM bank_transactions
     WHERE statement_type = 'credit_card' AND statement_month = $2
       AND (CASE WHEN bank = '中國信託' THEN '中信' ELSE regexp_replace(bank, '(商業)?銀行$', '') END) || '信用卡' = $1
     ORDER BY txn_date, source_seq`, [title, month]);
  const name = rows[0]?.source_file;
  let file: CardStatement['file'];
  if (name) {
    const kept = await db.query<{ id: string }>("SELECT id FROM statement_imports WHERE ledger_id = $1 AND name = $2 AND status = 'imported' ORDER BY created_at DESC LIMIT 1", [ledgerId(), name]);
    const drive = kept.rows[0] ? undefined : await db.query<{ drive_file_id: string }>('SELECT drive_file_id FROM statement_files WHERE ledger_id = $1 AND name = $2', [ledgerId(), name]);
    if (kept.rows[0]) file = { href: `/api/imports/${kept.rows[0].id}/file`, inDrive: false };
    else if (drive?.rows[0] && /^[\w-]{10,200}$/.test(drive.rows[0].drive_file_id)) file = { href: `https://drive.google.com/file/d/${drive.rows[0].drive_file_id}/view`, inDrive: true };
  }
  return { file, rows: rows.map(row => ({ txnDate: row.txn_date, ...(row.post_date ? { postDate: row.post_date } : {}), description: row.description,
    memo: row.memo ?? '', amount: Number(row.amount), cardPayment: row.kind === 'card_payment',
    ...(row.foreign_currency && row.foreign_currency !== 'TWD' ? { foreignCurrency: row.foreign_currency, foreignAmount: Number(row.foreign_amount) } : {}) })) };
}
