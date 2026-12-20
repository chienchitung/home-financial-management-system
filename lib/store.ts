import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { type Draft, type Ledger, type Schedule, type Snapshot } from './model';
import { autoSettleCandidates, checklist, isExpected, shiftMonth, summarize, taipeiToday } from './summary';

/** Local storage for running the app on one computer without a database. */
export const directory = process.env.LEDGER_DATA_DIR || join(process.cwd(), '.ledger-data');
const path = join(directory, 'ledger.json');
const month = taipeiToday().slice(0, 7);

/** A new ledger starts empty; the default salary is private configuration, never in source. */
export function emptyLedger(env: Record<string, string | undefined> = process.env): Snapshot {
  const salary = Number(env.LEDGER_DEFAULT_SALARY ?? 0);
  return { month: taipeiToday().slice(0, 7), salary: Number.isSafeInteger(salary) && salary >= 0 ? salary : 0,
    synced: false, drafts: [], bills: [], entries: [], schedules: [] };
}
export function read(): Snapshot {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return emptyLedger();
  }
}
function save(data: Snapshot) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Preserve the pre-upgrade data once, before the first write with the new fields.
  if (existsSync(path) && !existsSync(path + '.before-v020')) {
    writeFileSync(path + '.before-v020', readFileSync(path), { mode: 0o600 });
  }
  writeFileSync(path + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(path + '.tmp', path);
}
/** An input or business-rule problem the user can fix; anything else is a server failure. */
export class LedgerError extends Error {}
function requireValue(condition: unknown, message: string): asserts condition { if (!condition) throw new LedgerError(message); }
const amountValid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 999999999;
const dateValid = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const date = new Date(v);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === v;
};
const validMonth = (v: unknown): v is string => typeof v === 'string' && /^(20\d{2})-(0[1-9]|1[0-2])$/.test(v);
const titleValid = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 100;
function reopen(data: Snapshot, ...months: string[]) { for (const key of months) if (data.completedMonths) delete data.completedMonths[key]; }
function original(draft: Draft) { return draft.original ?? { title: draft.title, month: draft.month, due: draft.due, amount: draft.amount }; }
function billFields(data: Snapshot, input: Record<string, unknown>, bill: Draft) {
  requireValue(titleValid(input.title) && validMonth(input.month) && dateValid(input.due) && amountValid(input.amount), '請核對名稱、月份、金額及期限。');
  requireValue(input.source === 'paper' || input.source === 'card', '請選擇固定帳單或信用卡。');
  // The same bill photographed or typed twice: same month, same name and same amount as a bill already kept.
  const same = (title: string) => title.replace(/\s+/g, '').replace(/臺/g, '台');
  const twin = data.bills.find(item => item.id !== bill.id && !item.voidedOn && item.month === input.month
    && item.amount === input.amount && same(item.title) === same(input.title as string));
  requireValue(!twin, `${input.month} 已經有一張「${twin?.title}」${input.amount} 元的帳單，這張應該是重複的，可以刪除這份草稿。`);
  const scheduleId = typeof input.scheduleId === 'string' && input.scheduleId ? input.scheduleId : undefined;
  const schedule = data.schedules?.find(item => item.id === scheduleId);
  if (scheduleId) {
    requireValue(schedule && isExpected(schedule, input.month) && schedule.source === input.source, '固定帳單項目與月份或類型不符，請重新選擇。');
    requireValue(!data.bills.some(item => !item.voidedOn && item.id !== bill.id && item.month === input.month && item.scheduleId === scheduleId), '這個固定帳單本期已存在，請修改既有帳單。');
  }
  return { title: input.title.trim(), month: input.month, due: input.due, amount: input.amount,
    source: input.source, scheduleId, autoDebit: input.autoDebit === true,
    coveredByCard: input.source === 'paper' && input.coveredByCard === true } as const;
}
/** Words a bill's printed name may use for the same kind of fixed bill. */
const billKinds = [/電費|電力|台電/, /水費|自來水|水務|水公司/, /瓦斯|天然氣|燃氣/, /電信|中華電|台灣大|遠傳|台哥大|亞太/, /管理費/];
/**
 * The fixed paper bill a photographed bill belongs to: due that month, not received yet,
 * and named alike (one name contains the other, or both are the same kind, e.g. 台電電費 and 電費).
 */
export function matchSchedule(data: Snapshot, title: string, month: string) {
  const taken = (id: string) => data.bills.some(bill => !bill.voidedOn && bill.month === month && bill.scheduleId === id)
    || data.drafts.some(draft => draft.month === month && draft.scheduleId === id);
  const alike = (name: string) => name.includes(title) || title.includes(name) || billKinds.some(kind => kind.test(name) && kind.test(title));
  return (data.schedules ?? []).find(item => item.source === 'paper' && isExpected(item, month) && !taken(item.id) && alike(item.title));
}
export type ApplyOptions = { attachmentExists: (id: string) => boolean };
const fileAttachmentExists = (id: string) => existsSync(join(directory, 'attachments', id + '.json'));

/**
 * The photo a deleted draft leaves behind, if nothing else still uses it.
 * Saved and removed bills keep their photos; a draft or removed bill deleted outright drops its own.
 */
export function orphanedAttachment(before: Snapshot, input: Record<string, unknown>, after: Snapshot) {
  const id = input.action === 'delete_draft' ? before.drafts.find(item => item.id === input.id)?.attachmentId
    : input.action === 'delete_bill' ? before.bills.find(item => item.id === input.id)?.attachmentId : undefined;
  return id && !JSON.stringify(after).includes(id) ? id : undefined;
}

/** Local JSON storage: read, apply and save in one step. */
export function mutate(input: Record<string, unknown>) {
  const before = read();
  const data = apply(JSON.parse(JSON.stringify(before)) as Snapshot, input, { attachmentExists: fileAttachmentExists });
  save(data);
  const orphan = orphanedAttachment(before, input, data);
  if (orphan) for (const name of [orphan, orphan + '.json']) rmSync(join(directory, 'attachments', name), { force: true });
  return input.action === 'reset' ? read() : data;
}

/** Business rules only; storage-independent. Mutates and returns `data` (a fresh ledger for reset). */
export function apply(data: Snapshot, input: Record<string, unknown>, options: ApplyOptions): Snapshot {
  switch (input.action) {
    case 'manual_draft': {
      requireValue(validMonth(input.month), '請選擇月份。');
      data.drafts.push({ id: randomUUID(), title: '', month: input.month, due: '', amount: 0, source: 'paper', manual: true, amountUnfilled: true });
      reopen(data, input.month); break;
    }
    case 'delete_draft': {
      const draft = data.drafts.find(item => item.id === input.id);
      requireValue(draft, '草稿不存在或已儲存到帳本。');
      data.drafts = data.drafts.filter(item => item.id !== draft.id);
      reopen(data, draft.month); break;
    }
    case 'save_draft': {
      const draft = data.drafts.find(item => item.id === input.id);
      requireValue(draft && draft.source !== 'bank', '草稿不存在或僅供查閱。');
      // Partial drafts may be kept, but must still be validated before becoming a bill.
      requireValue(typeof input.title === 'string' && input.title.trim().length <= 100 && validMonth(input.month), '請核對名稱與月份。');
      requireValue(input.amount === null || amountValid(input.amount), '金額請填非負整數。');
      requireValue(input.due === '' || dateValid(input.due), '繳費期限有誤。');
      requireValue(input.source === 'paper' || input.source === 'card', '請選擇帳單類型。');
      const oldMonth = draft.month;
      draft.original = original(draft);
      Object.assign(draft, { title: input.title.trim(), month: input.month, due: input.due, amount: input.amount ?? 0,
        amountUnfilled: input.amount === null, source: input.source,
        scheduleId: typeof input.scheduleId === 'string' ? input.scheduleId : undefined,
        autoDebit: input.autoDebit === true, coveredByCard: input.source === 'paper' && input.coveredByCard === true });
      reopen(data, oldMonth, draft.month); break;
    }
    case 'photo_draft': {
      // A photographed bill becomes a draft beside its photo; the user checks or types what it says.
      requireValue(validMonth(input.month), '請選擇月份。');
      const attachmentId = input.attachmentId;
      requireValue(typeof attachmentId === 'string' && /^[a-f0-9-]{36}$/.test(attachmentId) && options.attachmentExists(attachmentId), '照片不存在，請重新上傳。');
      // Fields read from the photo (when bill reading is set up) are only suggestions the user still confirms.
      const title = typeof input.title === 'string' && titleValid(input.title) ? input.title.trim() : '';
      const amount = amountValid(input.amount) && input.amount > 0 ? input.amount : undefined;
      const due = dateValid(input.due) ? input.due : '';
      // A photo of a fixed bill (電費, 水費, 瓦斯…) is filed under that fixed bill, so the month's checklist shows it as received.
      const schedule = title ? matchSchedule(data, title, input.month) : undefined;
      data.drafts.push({ id: randomUUID(), title: schedule?.title ?? title, month: input.month, due, amount: amount ?? 0, source: 'paper', manual: true,
        amountUnfilled: amount === undefined, attachmentId, ...(schedule ? { scheduleId: schedule.id } : {}) });
      reopen(data, input.month);
      break;
    }
    case 'schedule_draft': {
      requireValue(validMonth(input.month), '請選擇月份。');
      const schedule = data.schedules?.find(item => item.id === input.id);
      requireValue(schedule && isExpected(schedule, input.month), '這個月份無此固定帳單。');
      requireValue(!checklist(data, input.month).find(item => item.id === input.id && (item.bill || item.draft)), '這份帳單已存在，請從清單開啟。');
      const days = new Date(Date.UTC(Number(input.month.slice(0,4)), Number(input.month.slice(5)), 0)).getUTCDate();
      data.drafts.push({ id: randomUUID(), title: schedule.title, month: input.month, due: input.month + '-' + String(Math.min(days, schedule.dueDay)).padStart(2, '0'), amount: 0,
        source: schedule.source, scheduleId: schedule.id, autoDebit: schedule.autoDebit, coveredByCard: schedule.coveredByCard });
      reopen(data, input.month);
      break;
    }
    case 'confirm': {
      const draft = data.drafts.find(item => item.id === input.id);
      requireValue(draft, '草稿已確認或不存在。');
      requireValue(draft.source !== 'bank', '存款對帳單僅供查閱，不轉成帳單支出。');
      const fields = billFields(data, input, draft);
      // A confirmed bill always has a checked amount; the draft's "not filled yet" flag does not carry over.
      data.bills.push({ ...draft, ...fields, amountUnfilled: undefined, original: original(draft) });
      data.drafts = data.drafts.filter(item => item.id !== draft.id);
      reopen(data, draft.month, fields.month);
      break;
    }
    case 'edit_bill': {
      const bill = data.bills.find(item => item.id === input.id && !item.voidedOn);
      requireValue(bill, '帳單不存在或已作廢。');
      const fields = billFields(data, input, bill);
      const oldMonth = bill.month;
      bill.original = original(bill);
      Object.assign(bill, fields);
      reopen(data, oldMonth, fields.month);
      break;
    }
    case 'void_bill':
    case 'restore_bill': {
      const bill = data.bills.find(item => item.id === input.id);
      requireValue(bill, '帳單不存在。');
      if (input.action === 'void_bill') bill.voidedOn = new Date().toISOString();
      else {
        requireValue(!bill.scheduleId || !data.bills.some(item => item.id !== bill.id && !item.voidedOn && item.month === bill.month && item.scheduleId === bill.scheduleId), '同一期已有有效帳單，請先處理重複項目。');
        delete bill.voidedOn;
      }
      reopen(data, bill.month); break;
    }
    case 'delete_bill': {
      // Only a removed bill can be deleted for good: a bill still counted must be removed first.
      const bill = data.bills.find(item => item.id === input.id);
      requireValue(bill?.voidedOn, '只有已移除的帳單可以永久刪除。');
      data.bills = data.bills.filter(item => item.id !== bill.id);
      break;
    }
    case 'pay':
    case 'unpay': {
      const bill = data.bills.find(item => item.id === input.id && !item.voidedOn);
      requireValue(bill, '帳單不存在或已作廢。');
      // Undoing a payment on an auto-debit bill whose date has passed means the debit did not happen:
      // stop treating it as automatic so it is not marked paid again.
      if (input.action === 'unpay') { delete bill.paidOn; if (bill.autoDebit && bill.due <= taipeiToday()) bill.autoDebit = false; }
      else {
        requireValue(!bill.coveredByCard, '信用卡代繳請在卡費帳單確認繳款。');
        requireValue(!bill.paidOn && dateValid(input.date) && input.date <= taipeiToday(), '請填寫今天或之前的實際繳款日。');
        bill.paidOn = input.date;
      }
      break;
    }
    case 'auto_settle': {
      // Auto-debit bills are paid by the bank: on the matched debit date when statements show it, else on the due date.
      const today = taipeiToday();
      const raw = input.matches && typeof input.matches === 'object' ? input.matches as Record<string, unknown> : {};
      const matches = Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => dateValid(entry[1]) && entry[1] <= today));
      for (const bill of autoSettleCandidates(data, today, matches)) bill.paidOn = matches[bill.id] ?? bill.due;
      break;
    }
    case 'statement_bill': {
      // A card statement read from Drive: create its bill, or update it while still unpaid.
      requireValue(titleValid(input.title) && validMonth(input.month) && dateValid(input.due) && amountValid(input.amount), '對帳單的帳單資料不完整。');
      const title = input.title.trim();
      const existing = data.bills.find(item => !item.voidedOn && item.source === 'card' && item.month === input.month && item.title === title);
      if (existing) {
        if (!existing.paidOn) { existing.amount = input.amount; existing.due = input.due; }
      } else {
        data.bills.push({ id: randomUUID(), title, month: input.month, due: input.due, amount: input.amount, source: 'card', autoDebit: input.autoDebit !== false });
      }
      reopen(data, input.month); break;
    }
    case 'schedule': {
      requireValue(titleValid(input.title) && validMonth(input.startMonth) && (input.endMonth === '' || input.endMonth == null || (validMonth(input.endMonth) && input.endMonth >= input.startMonth)), '請核對固定帳單名稱及起訖月份。');
      requireValue([1,2,12].includes(Number(input.interval)) && Number.isInteger(input.dueDay) && Number(input.dueDay) >= 1 && Number(input.dueDay) <= 31, '請設定週期及每期繳費日。');
      requireValue(input.source === 'paper' || input.source === 'card', '請選擇帳單類型。');
      data.schedules ??= [];
      const existing = data.schedules.find(item => item.id === input.id);
      requireValue(!input.id || existing, '固定帳單項目不存在。');
      const schedule: Schedule = { id: existing?.id ?? randomUUID(), title: input.title.trim(), source: input.source,
        startMonth: input.startMonth, endMonth: (input.endMonth || undefined) as string | undefined,
        interval: Number(input.interval) as Schedule['interval'], dueDay: Number(input.dueDay),
        autoDebit: input.autoDebit === true, coveredByCard: input.source === 'paper' && input.coveredByCard === true };
      if (existing) Object.assign(existing, schedule); else data.schedules.push(schedule);
      // A changed checklist must be reviewed again; never erase actual bills.
      data.completedMonths = {}; break;
    }
    case 'complete_month': {
      requireValue(validMonth(input.month), '月份有誤。');
      if (input.complete === true) {
        requireValue(checklist(data, input.month).every(item => item.bill), '固定帳單還沒收齊，請先補齊清單。');
        requireValue(!data.drafts.some(item => item.source !== 'bank' && item.month === input.month), '本月仍有帳單待核對。');
      }
      data.completedMonths ??= {}; data.completedMonths[input.month] = input.complete === true; break;
    }
    case 'investment': {
      requireValue(validMonth(input.month) && (input.amount === null || amountValid(input.amount)) && (input.dividends === null || amountValid(input.dividends)), '金額請填非負整數；未確認可留白。');
      data.investments ??= {}; data.investments[input.month] = { amount: input.amount as number | null, dividends: input.dividends as number | null }; break;
    }
    case 'salary': {
      requireValue(validMonth(input.month) && amountValid(input.amount), '請填寫有效月份與薪資。');
      const receipt = input.receivedOn;
      requireValue(!receipt || (dateValid(receipt) && receipt <= taipeiToday()), '請填寫今天或之前的實際入帳日。');
      const lastDay = new Date(Date.UTC(Number(input.month.slice(0,4)), Number(input.month.slice(5)), 0)).getUTCDate();
      const existing = data.entries.find(item => item.kind === 'income' && item.date.startsWith(input.month as string));
      if (existing) existing.amount = input.amount;
      else data.entries.push({id:'salary-'+input.month,date:input.month+'-'+lastDay,label:'月底薪資',amount:input.amount,kind:'income'});
      data.salaryReceipts ??= {};
      if (receipt) data.salaryReceipts[input.month] = receipt as string; else delete data.salaryReceipts[input.month];
      break;
    }
    case 'month_income': {
      // Salary and investment saved together; the caller discards `data` if either step throws.
      apply(data, { action: 'salary', month: input.month, amount: input.salary, receivedOn: input.receivedOn }, options);
      apply(data, { action: 'investment', month: input.month, amount: input.amount, dividends: input.dividends }, options);
      break;
    }
    case 'reset': return emptyLedger();
    default: throw new LedgerError('無法識別此操作。');
  }
  return data;
}
export function present(data: Snapshot): Ledger {
  const months = new Set([data.month, month, ...data.bills.map(item => item.month), ...data.drafts.map(item => item.month),
    ...Object.keys(data.investments ?? {}), ...Object.keys(data.completedMonths ?? {}),
    ...data.entries.filter(item => item.kind === 'income').map(item => item.date.slice(0,7))]);
  for (const schedule of data.schedules ?? []) {
    for (let key = schedule.startMonth; key <= month && (!schedule.endMonth || key <= schedule.endMonth); key = shiftMonth(key, schedule.interval)) months.add(key);
  }
  return { ...data, totals: Object.fromEntries([...months].map(key => [key, summarize(data, key)])) };
}
