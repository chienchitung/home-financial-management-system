/**
 * Bank, card and debit-card statements read from PDFs. Gemini returns the raw reading; everything here
 * is plain validation and arithmetic so a misread shows up as a failed check before anything is imported.
 * Sign convention (same as the imported history): money leaving is negative, money arriving is positive.
 */
export type StatementType = 'account' | 'credit_card' | 'debit_card' | 'securities' | 'other';
export type StatementRow = {
  account: string; txnDate: string; postDate?: string; description: string; memo: string; amount: number;
  balance?: number; currency: string; foreignCurrency?: string; foreignAmount?: number;
  /** Paying a credit card bill (from an account, or the payment line on a card statement). */
  cardPayment: boolean;
};
export type StatementAccount = { account: string; currency: string; openingBalance?: number; closingBalance?: number };
export type Statement = {
  bank: string; statementType: StatementType; statementMonth: string;
  amountDue?: number; dueDate?: string; previousBalance?: number;
  accounts: StatementAccount[]; rows: StatementRow[];
};
export type StatementCheck = { label: string; ok: boolean; detail: string };

export const STATEMENT_PROMPT = `這是一份台灣金融機構的電子對帳單 PDF（銀行存款、信用卡、簽帳金融卡或證券）。檔名：{{name}}
請完整讀出所有交易，不要省略、不要合併，也不要自行加總。
- bank：銀行名稱全名，例如「台新銀行」「永豐銀行」「玉山銀行」「華南銀行」「中國信託」「台北富邦銀行」。
- statementType：account（存款／綜合對帳單）、credit_card（信用卡帳單）、debit_card（簽帳金融卡消費明細）、securities（證券）、other。
- statementMonth：對帳單的月份 YYYY-MM（以帳單／對帳單上標示的年月為準，民國年換算為西元，例如 115 年 = 2026 年）。
- 信用卡：amountDue 本期應繳總額（不是最低應繳；本期不用繳或溢繳填 0）、dueDate 繳款截止日 YYYY-MM-DD（帳單上沒寫「繳款截止日」字樣時，用自動扣款日或繳款聯上的日期）、previousBalance 上期應繳總額。
- accounts：每個帳戶的帳號（照 PDF 上的遮罩寫法原樣抄寫，例如 012-34*-**567-*）、幣別、期初與期末餘額。信用卡可留空陣列。
- transactions：每一筆交易。
  - account：帳號；信用卡填卡號末四碼（PDF 有寫才填），繳款、利息等不屬於特定卡的列填空字串。
  - txnDate：交易日（消費日）YYYY-MM-DD；postDate：入帳日（信用卡才有）。
  - description：摘要／商店名稱，照 PDF 原文抄寫（保留全形字），不要翻譯或改寫；memo：備註欄原文，沒有填空字串。
  - amount：新台幣金額，存款「支出／提款」為負、「存入」為正；信用卡「消費」為負、「繳款、退款、回饋」為正。外幣消費填換算後的新台幣金額。
  - balance：該列之後的帳戶餘額（存款才有）。
  - currency：該列的幣別（外幣存款帳戶填該外幣）；foreignCurrency/foreignAmount：信用卡外幣消費的原幣別與原幣金額。
  - cardPayment：這筆是否為「繳信用卡費」（存款帳戶扣卡費、或信用卡帳單上的繳款紀錄）。
看不清楚的欄位填 null。`;

export const STATEMENT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    bank: { type: 'STRING' },
    statementType: { type: 'STRING', enum: ['account', 'credit_card', 'debit_card', 'securities', 'other'] },
    statementMonth: { type: 'STRING' },
    amountDue: { type: 'NUMBER', nullable: true },
    dueDate: { type: 'STRING', nullable: true },
    previousBalance: { type: 'NUMBER', nullable: true },
    accounts: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      account: { type: 'STRING' }, currency: { type: 'STRING', nullable: true },
      openingBalance: { type: 'NUMBER', nullable: true }, closingBalance: { type: 'NUMBER', nullable: true },
    }, required: ['account'] } },
    transactions: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      account: { type: 'STRING', nullable: true }, txnDate: { type: 'STRING' }, postDate: { type: 'STRING', nullable: true },
      description: { type: 'STRING' }, memo: { type: 'STRING', nullable: true }, amount: { type: 'NUMBER' },
      balance: { type: 'NUMBER', nullable: true }, currency: { type: 'STRING', nullable: true },
      foreignCurrency: { type: 'STRING', nullable: true }, foreignAmount: { type: 'NUMBER', nullable: true },
      cardPayment: { type: 'BOOLEAN', nullable: true },
    }, required: ['txnDate', 'description', 'amount'] } },
  },
  required: ['bank', 'statementType', 'statementMonth', 'accounts', 'transactions'],
};

export class StatementError extends Error {}

/**
 * A date as YYYY-MM-DD, or undefined. Statements print dates as 2027/01/06, 2027.01.06 or the ROC 116/01/06,
 * and the model sometimes copies them as printed, so those are converted rather than dropped.
 */
export const toDate = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{3,4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value.trim());
  if (!match) return undefined;
  const year = Number(match[1]) + (match[1].length === 3 ? 1911 : 0);
  const iso = `${year}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  const date = new Date(iso);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === iso ? iso : undefined;
};
const num = (value: unknown) => {
  const parsed = typeof value === 'string' ? Number(value.replace(/[,\s]/g, '')) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : undefined;
};
const text = (value: unknown, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const currency = (value: unknown) => typeof value === 'string' && /^[A-Z]{3}$/.test(value.trim().toUpperCase()) ? value.trim().toUpperCase() : 'TWD';
const TYPES: StatementType[] = ['account', 'credit_card', 'debit_card', 'securities', 'other'];

/** Insurance receipts, policies and cards kept beside the statements: not statements, so Drive sync leaves them alone. */
export function notStatement(name: string) {
  return /(保險|產險|壽險|保單|強制險|任意險)/.test(name);
}

/** Bank, type and month from a file name such as 「台新銀行_2026年10月_信用卡電子帳單.pdf」, when it follows that pattern. */
export function hintFromName(name: string): { bank?: string; statementType?: StatementType; statementMonth?: string } {
  const month = name.match(/(20\d{2})年(\d{1,2})月/);
  const bank = name.match(/^([^_]+?(?:銀行|信託|證券))_/);
  const statementType: StatementType | undefined = /信用卡/.test(name) ? 'credit_card' : /簽帳金融卡/.test(name) ? 'debit_card'
    : /證券|複委託/.test(name) ? 'securities' : /對帳單|存款/.test(name) ? 'account' : undefined;
  return {
    ...(bank ? { bank: bank[1] } : {}), ...(statementType ? { statementType } : {}),
    ...(month && Number(month[2]) >= 1 && Number(month[2]) <= 12 ? { statementMonth: `${month[1]}-${month[2].padStart(2, '0')}` } : {}),
  };
}

/** Turns Gemini's JSON into a Statement, dropping malformed rows; throws when the essentials are missing. */
export function normalizeStatement(raw: unknown, name = ''): Statement {
  if (!raw || typeof raw !== 'object') throw new StatementError('無法讀懂辨識結果。');
  const data = raw as Record<string, unknown>;
  const hint = hintFromName(name);
  const statementType = TYPES.includes(data.statementType as StatementType) ? data.statementType as StatementType : hint.statementType ?? 'other';
  const statementMonth = typeof data.statementMonth === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(data.statementMonth) ? data.statementMonth : hint.statementMonth;
  const bank = hint.bank ?? text(data.bank, 40);
  if (!bank) throw new StatementError('看不出是哪家銀行的對帳單。');
  if (!statementMonth) throw new StatementError('看不出對帳單月份。');
  const rows: StatementRow[] = [];
  for (const item of Array.isArray(data.transactions) ? data.transactions : []) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const amount = num(row.amount); const description = text(row.description);
    const txnDate = toDate(row.txnDate); const postDate = toDate(row.postDate);
    if (!txnDate || amount === undefined || !description) continue;
    const balance = num(row.balance); const foreignAmount = num(row.foreignAmount);
    rows.push({
      account: text(row.account, 60), txnDate, ...(postDate ? { postDate } : {}),
      description, memo: text(row.memo), amount, ...(balance !== undefined ? { balance } : {}), currency: currency(row.currency),
      ...(typeof row.foreignCurrency === 'string' && /^[A-Z]{3}$/i.test(row.foreignCurrency) && foreignAmount !== undefined
        ? { foreignCurrency: row.foreignCurrency.toUpperCase(), foreignAmount } : {}),
      cardPayment: row.cardPayment === true,
    });
  }
  const accounts: StatementAccount[] = [];
  for (const item of Array.isArray(data.accounts) ? data.accounts : []) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const opening = num(row.openingBalance); const closing = num(row.closingBalance);
    accounts.push({ account: text(row.account, 60), currency: currency(row.currency),
      ...(opening !== undefined ? { openingBalance: opening } : {}), ...(closing !== undefined ? { closingBalance: closing } : {}) });
  }
  const amountDue = num(data.amountDue); const previousBalance = num(data.previousBalance);
  return { bank, statementType, statementMonth, accounts, rows,
    ...(amountDue !== undefined ? { amountDue: Math.max(0, Math.round(amountDue)) } : {}),
    ...(toDate(data.dueDate) ? { dueDate: toDate(data.dueDate) } : {}),
    ...(previousBalance !== undefined ? { previousBalance } : {}) };
}

const round = (value: number) => Math.round(value * 100) / 100;
const fmt = (value: number) => new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 }).format(value);

/** Arithmetic checks a correct reading must pass: balances roll forward, and a card bill adds up to its amount due. */
export function checkStatement(statement: Statement): StatementCheck[] {
  const checks: StatementCheck[] = [];
  if (!statement.rows.length && statement.statementType !== 'credit_card') checks.push({ label: '交易筆數', ok: false, detail: '沒有讀到任何交易。' });
  if (statement.statementType === 'account') {
    for (const account of statement.accounts) {
      if (account.openingBalance === undefined || account.closingBalance === undefined) continue;
      const rows = statement.rows.filter(row => row.account === account.account && row.currency === account.currency);
      const expected = round(account.openingBalance + rows.reduce((sum, row) => sum + row.amount, 0));
      const ok = Math.abs(expected - account.closingBalance) < 0.01;
      checks.push({ label: `${account.account}（${account.currency}）餘額`, ok,
        detail: ok ? `期初 ${fmt(account.openingBalance)} ＋ ${rows.length} 筆交易 ＝ 期末 ${fmt(account.closingBalance)}` : `交易加總後應為 ${fmt(expected)}，對帳單期末為 ${fmt(account.closingBalance)}，差 ${fmt(round(account.closingBalance - expected))}` });
    }
    let broken = 0;
    const byAccount = new Map<string, StatementRow[]>();
    for (const row of statement.rows) byAccount.set(row.account + row.currency, [...(byAccount.get(row.account + row.currency) ?? []), row]);
    for (const rows of byAccount.values()) rows.forEach((row, index) => {
      const before = rows[index - 1]?.balance;
      if (index > 0 && before !== undefined && row.balance !== undefined && Math.abs(round(before + row.amount) - row.balance) >= 0.01) broken++;
    });
    if (broken) checks.push({ label: '逐筆餘額', ok: false, detail: `有 ${broken} 筆交易的金額與前後餘額對不上。` });
    else if (statement.rows.some(row => row.balance !== undefined)) checks.push({ label: '逐筆餘額', ok: true, detail: '每筆交易都和前後餘額相符。' });
  }
  if (statement.statementType === 'credit_card') {
    if (!statement.dueDate) checks.push({ label: '繳款期限', ok: false, detail: '沒有讀到，請在上方填入，否則匯入後不會建立帳單。' });
    if (statement.amountDue === undefined) checks.push({ label: '本期應繳', ok: false, detail: '沒有讀到本期應繳金額。' });
    else if (statement.previousBalance !== undefined) {
      const expected = Math.max(0, Math.round(statement.previousBalance - statement.rows.reduce((sum, row) => sum + row.amount, 0)));
      const ok = Math.abs(expected - statement.amountDue) <= 1;
      checks.push({ label: '本期應繳', ok, detail: ok ? `上期 ${fmt(statement.previousBalance)} － 繳款 ＋ 消費 ＝ 本期應繳 ${fmt(statement.amountDue)}`
        : `明細加總後應為 ${fmt(expected)}，帳單寫 ${fmt(statement.amountDue)}，差 ${fmt(statement.amountDue - expected)}` });
    } else checks.push({ label: '本期應繳', ok: true, detail: `本期應繳 ${fmt(statement.amountDue)}（無上期金額可交叉核對）` });
  }
  return checks;
}

/**
 * Account numbers are printed with masks that vary by bank ("12345**789*"). Reuse the form already stored for
 * the same bank when the visible characters agree, so classification rules keep matching.
 */
export function matchAccount(account: string, known: string[]) {
  if (!account || known.includes(account)) return account;
  const same = (a: string, b: string) => a.length === b.length && [...a].every((char, index) => {
    const other = b[index]; return char === other || /[*Xx＊]/.test(char) || /[*Xx＊]/.test(other);
  });
  const digits = (value: string) => value.replace(/\D/g, '');
  return known.find(item => same(item, account))
    ?? known.find(item => digits(item).length >= 3 && digits(account).length >= 3 && digits(item).slice(-3) === digits(account).slice(-3) && item.length === account.length)
    ?? account;
}

/** The bill a card statement creates in the ledger, named like 「台新信用卡」. */
export function cardBill(statement: Statement) {
  if (statement.statementType !== 'credit_card' || statement.amountDue === undefined || !statement.dueDate) return undefined;
  const short = statement.bank.replace(/(商業)?銀行$/, '').replace(/^中國信託$/, '中信');
  return { title: `${short}信用卡`, month: statement.statementMonth, due: statement.dueDate, amount: statement.amountDue };
}

/** Rows in the stored table's shape ("kind" drives how the cash-flow views count them). */
export function toTransactionRows(statement: Statement, knownAccounts: string[]) {
  return statement.rows.map((row, index) => ({
    txn_date: row.txnDate, post_date: row.postDate ?? null, bank: statement.bank, statement_type: statement.statementType,
    statement_month: statement.statementMonth, account: matchAccount(row.account, knownAccounts), currency: row.currency,
    description: row.description, memo: row.memo, amount: row.amount, balance: row.balance ?? null,
    foreign_currency: row.foreignCurrency ?? null, foreign_amount: row.foreignAmount ?? null,
    kind: statement.statementType === 'debit_card' ? 'debit_card_detail' : row.cardPayment ? 'card_payment' : 'normal',
    source_seq: index + 1,
  }));
}
