/** Account balances and holdings at each month end, read from the database's `asset_balances` view. */
export type AssetKind = 'bank' | 'securities' | 'other';
export type AssetRow = {
  month: string; kind: AssetKind; institution: string; label: string;
  currency: string; amount: number; amountTwd: number; asOf: string;
};
export type FxRate = { currency: string; rate: number; asOf: string };
/** One line of a brokerage statement: what was held at that statement's date. */
export type HoldingRow = {
  month: string; asOf: string; broker: string; market: string; symbol: string; name: string; currency: string;
  /** Cost and unrealized gain are null when the broker's statement does not give them. */
  shares: number; cost: number | null; value: number; gain: number | null; dividends: number | null;
  /** Set when `dividends` counts only payouts from this date on (e.g. read from bank deposits), not since the first purchase. */
  dividendsSince?: string;
};
export type AssetData = { available: boolean; rows: AssetRow[]; rates: FxRate[]; holdings?: HoldingRow[] };

/** 「2026 年至今」 for a year start, else 「2026/3/5 起」. */
export const sinceLabel = (date: string) => date.endsWith('-01-01') ? `${date.slice(0, 4)} 年至今` : `${date.slice(0, 4)}/${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))} 起`;

export type HoldingKind = 'stock' | 'etf' | 'foreign';
export type Holding = HoldingRow & {
  kind: HoldingKind;
  /** Amounts in NT$ at the rates used for the balances. */
  valueTwd: number; costTwd: number | null; gainTwd: number | null; dividendsTwd: number | null;
  share: number;
  /** Shares added since the broker's previous statement (regular purchases), when known. */
  added?: number;
};
export type HoldingSummary = {
  month: string; asOf: string; total: number; gain: number; gainUnknown: boolean; dividends: number; brokers: string[];
  /** Brokers whose dividends start at a date rather than at the first purchase, e.g. 「富邦證券 2026 年至今」. */
  partialDividends: string[];
  groups: { kind: HoldingKind; label: string; value: number; share: number }[];
  items: Holding[];
};

export type AssetMonth = { month: string; bank: number; securities: number; other: number; total: number };
export type AssetInstitution = { institution: string; total: number; accounts: AssetRow[] };
export type AssetSummary = {
  month: string;
  months: AssetMonth[];
  latest: AssetMonth;
  /** Change since the previous month, and since the first month shown. */
  monthChange?: number;
  sinceStart?: { from: string; change: number };
  institutions: AssetInstitution[];
  /** Accounts whose last statement is from before the month end shown. */
  stale: AssetRow[];
  foreign: FxRate[];
};

const monthEnd = (month: string) => {
  const [year, value] = month.split('-').map(Number);
  return new Date(Date.UTC(year, value, 0)).toISOString().slice(0, 10);
};

export function summarizeAssets(data: AssetData, month?: string): AssetSummary | undefined {
  if (!data.rows.length) return undefined;
  const totals = new Map<string, AssetMonth>();
  for (const row of data.rows) {
    const entry = totals.get(row.month) ?? { month: row.month, bank: 0, securities: 0, other: 0, total: 0 };
    entry[row.kind] += row.amountTwd; entry.total += row.amountTwd;
    totals.set(row.month, entry);
  }
  const months = [...totals.values()].sort((a, b) => a.month.localeCompare(b.month));
  const latest = months.find(entry => entry.month === month) ?? months[months.length - 1];
  const index = months.indexOf(latest);
  const rows = data.rows.filter(row => row.month === latest.month && row.amountTwd !== 0);
  const byInstitution = new Map<string, AssetRow[]>();
  for (const row of rows) byInstitution.set(row.institution, [...(byInstitution.get(row.institution) ?? []), row]);
  const institutions = [...byInstitution].map(([institution, accounts]) => ({
    institution,
    total: accounts.reduce((sum, row) => sum + row.amountTwd, 0),
    accounts: accounts.sort((a, b) => b.amountTwd - a.amountTwd),
  })).sort((a, b) => b.total - a.total);
  // A statement dated in the last week of the month is current; older ones are carried forward.
  const cutoff = new Date(Date.parse(monthEnd(latest.month)) - 7 * 86400000).toISOString().slice(0, 10);
  const used = new Set(rows.map(row => row.currency));
  return {
    month: latest.month, months, latest,
    monthChange: index > 0 ? latest.total - months[index - 1].total : undefined,
    sinceStart: index > 0 ? { from: months[0].month, change: latest.total - months[0].total } : undefined,
    institutions,
    stale: rows.filter(row => row.asOf < cutoff),
    foreign: data.rates.filter(rate => rate.currency !== 'TWD' && used.has(rate.currency)),
  };
}

const HOLDING_LABELS: Record<HoldingKind, string> = { stock: '個股', etf: 'ETF', foreign: '海外股票' };
const holdingKind = (row: HoldingRow): HoldingKind =>
  row.market !== 'TW' ? 'foreign' : /^00/.test(row.symbol) || /ETF/i.test(row.name) ? 'etf' : 'stock';

/** Each broker's holdings from its last statement on or before the month shown, largest first. */
export function summarizeHoldings(data: AssetData, month: string): HoldingSummary | undefined {
  const all = data.holdings ?? [];
  const accounts = new Map<string, string[]>();
  for (const row of all) {
    const key = `${row.broker}|${row.market}|${row.currency}`;
    if (!accounts.has(key)) accounts.set(key, []);
    if (!accounts.get(key)!.includes(row.month)) accounts.get(key)!.push(row.month);
  }
  const rate = (currency: string) => currency === 'TWD' ? 1 : data.rates.find(item => item.currency === currency)?.rate ?? 1;
  const items: Holding[] = [];
  for (const [key, months] of accounts) {
    const sorted = months.filter(value => value <= month).sort();
    const current = sorted[sorted.length - 1];
    if (!current) continue;
    const previous = sorted[sorted.length - 2];
    const inAccount = (row: HoldingRow, statement: string) => `${row.broker}|${row.market}|${row.currency}` === key && row.month === statement;
    for (const row of all.filter(item => inAccount(item, current) && item.shares > 0)) {
      const fx = rate(row.currency);
      const before = previous ? all.find(item => inAccount(item, previous) && item.symbol === row.symbol) : undefined;
      const added = previous ? Math.round((row.shares - (before?.shares ?? 0)) * 10000) / 10000 : undefined;
      items.push({ ...row, kind: holdingKind(row), share: 0,
        valueTwd: Math.round(row.value * fx), costTwd: row.cost === null ? null : Math.round(row.cost * fx), gainTwd: row.gain === null ? null : Math.round(row.gain * fx),
        dividendsTwd: row.dividends === null ? null : Math.round(row.dividends * fx),
        ...(added ? { added } : {}) });
    }
  }
  if (!items.length) return undefined;
  const total = items.reduce((sum, item) => sum + item.valueTwd, 0);
  for (const item of items) item.share = total ? item.valueTwd / total : 0;
  items.sort((a, b) => b.valueTwd - a.valueTwd);
  const groups = (['stock', 'etf', 'foreign'] as HoldingKind[]).map(kind => {
    const value = items.filter(item => item.kind === kind).reduce((sum, item) => sum + item.valueTwd, 0);
    return { kind, label: HOLDING_LABELS[kind], value, share: total ? value / total : 0 };
  }).filter(group => group.value > 0);
  return {
    month, total, groups, items,
    asOf: items.reduce((latest, item) => item.asOf > latest ? item.asOf : latest, ''),
    gain: items.reduce((sum, item) => sum + (item.gainTwd ?? 0), 0),
    gainUnknown: items.some(item => item.gainTwd === null),
    dividends: items.reduce((sum, item) => sum + (item.dividendsTwd ?? 0), 0),
    brokers: [...new Set(items.map(item => item.broker))],
    partialDividends: [...new Set(items.filter(item => item.dividendsSince).map(item => `${item.broker} ${sinceLabel(item.dividendsSince!)}`))],
  };
}
