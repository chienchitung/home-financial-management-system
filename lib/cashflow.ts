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
  /** Every account and card statement for this month has been imported. */
  complete: boolean;
};
export type OneoffItem = { month: string; label: string; amount: number };
export type CashflowData = { available: boolean; months: CashflowMonth[]; oneoff: OneoffItem[] };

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
  onetimeIncome: number;
};

export const monthIncome = (row: CashflowMonth) => row.salary + row.otherIncome + row.investIncome;

function range(values: number[]): Range {
  const total = values.reduce((sum, value) => sum + value, 0);
  return { average: Math.round(total / values.length), min: Math.min(...values), max: Math.max(...values) };
}

/** Averages over the most recent complete months (up to `limit`); undefined when none is complete. */
export function summarizeCashflow(data: CashflowData, limit = 12): CashflowSummary | undefined {
  const months = data.months.filter(row => row.complete).sort((a, b) => a.month.localeCompare(b.month)).slice(-limit);
  if (!months.length) return undefined;
  const from = months[0].month;
  const through = months[months.length - 1].month;
  const groups = new Map<string, number>();
  for (const item of data.oneoff) {
    if (item.month < from || item.month > through) continue;
    groups.set(item.label || '其他', (groups.get(item.label || '其他') ?? 0) + item.amount);
  }
  const sum = (pick: (row: CashflowMonth) => number) => months.reduce((total, row) => total + pick(row), 0);
  return {
    months, from, through,
    income: range(months.map(monthIncome)),
    salary: Math.round(sum(row => row.salary) / months.length),
    investIncome: Math.round(sum(row => row.investIncome) / months.length),
    daily: range(months.map(row => row.dailySpend)),
    surplus: range(months.map(row => monthIncome(row) - row.dailySpend)),
    oneoffTotal: sum(row => row.oneoffSpend),
    oneoffGroups: [...groups].map(([label, amount]) => ({ label, amount })).filter(group => group.amount !== 0).sort((a, b) => b.amount - a.amount),
    investedTotal: sum(row => row.invested),
    onetimeIncome: sum(row => row.onetimeIncome),
  };
}

/** Fictional figures for the local demo, so the overview can be tried without a database. */
export function demoCashflow(through: string): CashflowData {
  const months: CashflowMonth[] = [];
  const [year, month] = through.split('-').map(Number);
  for (let index = 11; index >= 0; index--) {
    const serial = year * 12 + month - 1 - index;
    const key = `${Math.floor(serial / 12)}-${String(serial % 12 + 1).padStart(2, '0')}`;
    const wave = [3, -2, 5, 0, -4, 2, 6, -1, 1, -3, 4, 0][serial % 12];
    months.push({ month: key, salary: 52000 + (serial % 12 === 0 ? 40000 : 0), otherIncome: 800 + wave * 120, investIncome: serial % 3 === 0 ? 6200 : 1800,
      onetimeIncome: 0, dailySpend: 31000 + wave * 1500, oneoffSpend: serial % 12 === 5 ? 48000 : serial % 12 === 7 ? 16000 : 0,
      invested: 12000 + wave * 500, complete: index > 0 });
  }
  const oneoff = months.filter(row => row.oneoffSpend).map(row => ({ month: row.month, label: row.oneoffSpend > 20000 ? '家具家電' : '旅遊', amount: row.oneoffSpend }));
  return { available: true, months, oneoff };
}
