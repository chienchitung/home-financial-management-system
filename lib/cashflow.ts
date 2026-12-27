// Income and spending overview built from imported bank and card statements.
//
// The classification rules (which transaction is salary, spending, a transfer
// between own accounts, an investment, ...) contain private account details,
// so they live in the database as the views cashflow_monthly and
// cashflow_oneoff, never in this public repository. This module only defines
// the shape of those rows and the averages shown on the overview.

export type CashflowMonth = {
  month: string;
  salary: number;
  otherIncome: number;
  investIncome: number;
  /** Large one-time receipts (e.g. a family gift); shown apart from the monthly average. */
  onetimeIncome: number;
  dailySpend: number;
  /** Renovation, appliances, travel: large one-off spending kept out of the daily average. */
  oneoffSpend: number;
  /** Money moved into investments; negative when more was sold than bought. */
  invested: number;
  /** Purchases alone (sales not deducted), and the part of them that was regular saving (定期定額); absent on older databases. */
  bought?: number;
  dca?: number;
  /** Every account and card statement for this month has been imported. */
  complete: boolean;
};
export type OneoffItem = { month: string; label: string; amount: number };
/** Bank balances (every currency in NT$) at the latest month end that has any; absent when none are known. */
export type CashOnHand = { month: string; amount: number };
/** Income received in cash and entered by hand; already included in the months' one-time income. */
export type CashIncome = { id: string; month: string; label: string; amount: number };
/**
 * A large purchase paid in cash, entered by hand. Paid with cash drawn from the bank (fromBank), the withdrawal is
 * already in that month's daily spending, so the amount moves from daily to one-off spending; paid with cash that
 * never went through a bank, it is added as one-off spending.
 */
export type CashSpend = { id: string; month: string; label: string; amount: number; fromBank: boolean };
export type CashflowData = { available: boolean; months: CashflowMonth[]; oneoff: OneoffItem[]; incomeOneoff?: OneoffItem[]; cash?: CashOnHand;
  cashIncome?: CashIncome[];
  /** Already applied to months, oneoff and dailyGroups by applyCashSpend; listed for editing. */
  cashSpend?: CashSpend[];
  /** Daily spending per kind and month, when the database classifies it. */
  dailyGroups?: OneoffItem[] };

export type Range = { average: number; min: number; max: number };
export type CashflowSummary = {
  months: CashflowMonth[];
  from: string;
  through: string;
  income: Range;
  salary: number;
  investIncome: number;
  daily: Range;
  /** Average of (income − daily spending) per month. */
  surplus: Range;
  oneoffTotal: number;
  oneoffGroups: { label: string; amount: number }[];
  investedTotal: number;
  /** Totals of purchases and of regular-saving purchases; undefined unless every month has them. */
  boughtTotal?: number;
  dcaTotal?: number;
  /** Bonuses, refunds and other income that does not recur every month. */
  onetimeIncome: number;
  onetimeIncomeGroups: { label: string; amount: number }[];
  /** Daily spending of the period by kind, largest first; empty when not classified. */
  dailyGroups: { label: string; amount: number }[];
  /** Share of salary left after daily spending: dividends and one-off items are left out. Undefined without salary. */
  salarySavingRate?: number;
  /** Share of all income (one-time included) left after all spending (one-off included). Undefined without income. */
  actualSavingRate?: number;
};

export const monthIncome = (row: CashflowMonth) => row.salary + row.otherIncome + row.investIncome;

function range(values: number[]): Range {
  const total = values.reduce((sum, value) => sum + value, 0);
  return { average: Math.round(total / values.length), min: Math.min(...values), max: Math.max(...values) };
}

/** Calendar years that have at least one complete month, newest first. */
export function cashflowYears(data: CashflowData): string[] {
  return [...new Set(data.months.filter(row => row.complete).map(row => row.month.slice(0, 4)))].sort().reverse();
}

/**
 * Averages over complete months: the most recent ones (up to `period` months), or every complete month
 * of one calendar year when `period` is a year such as '2025'. Undefined when no month qualifies.
 */
export function summarizeCashflow(data: CashflowData, period: number | string = 12): CashflowSummary | undefined {
  const complete = data.months.filter(row => row.complete).sort((a, b) => a.month.localeCompare(b.month));
  const months = typeof period === 'string' ? complete.filter(row => row.month.startsWith(`${period}-`)) : complete.slice(-period);
  if (!months.length) return undefined;
  const from = months[0].month;
  const through = months[months.length - 1].month;
  const group = (items: OneoffItem[]) => {
    const groups = new Map<string, number>();
    for (const item of items) {
      if (item.month < from || item.month > through) continue;
      groups.set(item.label || '其他', (groups.get(item.label || '其他') ?? 0) + item.amount);
    }
    return [...groups].map(([label, amount]) => ({ label, amount })).filter(entry => entry.amount !== 0).sort((a, b) => b.amount - a.amount);
  };
  const sum = (pick: (row: CashflowMonth) => number) => months.reduce((total, row) => total + pick(row), 0);
  return {
    months, from, through,
    income: range(months.map(monthIncome)),
    salary: Math.round(sum(row => row.salary) / months.length),
    investIncome: Math.round(sum(row => row.investIncome) / months.length),
    daily: range(months.map(row => row.dailySpend)),
    surplus: range(months.map(row => monthIncome(row) - row.dailySpend)),
    oneoffTotal: sum(row => row.oneoffSpend),
    oneoffGroups: group(data.oneoff),
    investedTotal: sum(row => row.invested),
    ...(months.every(row => row.bought !== undefined && row.dca !== undefined)
      ? { boughtTotal: sum(row => row.bought ?? 0), dcaTotal: sum(row => row.dca ?? 0) } : {}),
    onetimeIncome: sum(row => row.onetimeIncome),
    onetimeIncomeGroups: group(data.incomeOneoff ?? []),
    dailyGroups: group(data.dailyGroups ?? []),
    ...rates(months),
  };
}

function rates(months: CashflowMonth[]) {
  const total = (pick: (row: CashflowMonth) => number) => months.reduce((sum, row) => sum + pick(row), 0);
  const salary = total(row => row.salary);
  const income = total(row => monthIncome(row) + row.onetimeIncome);
  return {
    ...(salary > 0 ? { salarySavingRate: (salary - total(row => row.dailySpend)) / salary } : {}),
    ...(income > 0 ? { actualSavingRate: (income - total(row => row.dailySpend + row.oneoffSpend)) / income } : {}),
  };
}

/** How many months of average daily spending the bank balances would cover. */
export function emergencyMonths(cash: CashOnHand | undefined, dailyAverage: number) {
  return cash && dailyAverage > 0 ? cash.amount / dailyAverage : undefined;
}

/** The daily-spending kind that bank withdrawals are classified under. */
export const WITHDRAWAL_GROUP = '現金與儲值';

/** Folds hand-entered cash purchases into the months: see CashSpend. */
export function applyCashSpend(data: CashflowData, items: CashSpend[]): CashflowData {
  if (!items.length) return { ...data, cashSpend: items };
  const months = data.months.map(row => {
    const own = items.filter(item => item.month === row.month);
    if (!own.length) return row;
    const moved = own.filter(item => item.fromBank).reduce((sum, item) => sum + item.amount, 0);
    const total = own.reduce((sum, item) => sum + item.amount, 0);
    return { ...row, dailySpend: row.dailySpend - moved, oneoffSpend: row.oneoffSpend + total };
  });
  const hasWithdrawals = (data.dailyGroups ?? []).some(item => item.label === WITHDRAWAL_GROUP);
  return {
    ...data, months, cashSpend: items,
    oneoff: [...data.oneoff, ...items.map(item => ({ month: item.month, label: item.label, amount: item.amount }))],
    ...(data.dailyGroups ? { dailyGroups: [...data.dailyGroups, ...(hasWithdrawals ? items.filter(item => item.fromBank)
      .map(item => ({ month: item.month, label: WITHDRAWAL_GROUP, amount: -item.amount })) : [])] } : {}),
  };
}

/** Single withdrawals from this amount up are asked about when their statement is imported. */
export const WITHDRAWAL_ASK_FROM = 10000;
/**
 * A cash withdrawal, by the statement's wording: "提款" or "現金提", never a transfer ("轉"), so moving money between
 * one's own accounts (跨行轉, 轉帳支取, CD轉出) and e-wallet top-ups (轉帳提 …) are not taken for cash.
 */
export const isCashWithdrawal = (description: string) => /提款|現金提/.test(description) && !/轉/.test(description);
export type Withdrawal = { index: number; txnDate: string; description: string; amount: number };

/**
 * The large withdrawals of a statement still worth asking about. Cash purchases already recorded for the month
 * (`recorded`, NT$) account for the earliest withdrawals first; those are returned as covered instead.
 */
export function withdrawalsToAsk(rows: { txnDate: string; description: string; amount: number; currency?: string }[], recorded: number) {
  const large = rows.map((row, index) => ({ index, txnDate: row.txnDate, description: row.description, amount: -row.amount, currency: row.currency ?? 'TWD' }))
    .filter(row => row.currency === 'TWD' && row.amount >= WITHDRAWAL_ASK_FROM && isCashWithdrawal(row.description))
    .sort((a, b) => a.txnDate.localeCompare(b.txnDate) || a.index - b.index)
    .map(({ currency: _currency, ...row }) => row);
  const ask: Withdrawal[] = []; const covered: Withdrawal[] = [];
  let left = recorded;
  for (const row of large) { if (left > 0) { covered.push(row); left -= row.amount; } else ask.push(row); }
  return { ask, covered };
}
