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
export type CashflowData = { available: boolean; months: CashflowMonth[]; oneoff: OneoffItem[]; incomeOneoff?: OneoffItem[]; cash?: CashOnHand;
  cashIncome?: CashIncome[];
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
