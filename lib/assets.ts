/** Account balances and holdings at each month end, read from the database's `asset_balances` view. */
export type AssetKind = 'bank' | 'securities' | 'other';
export type AssetRow = {
  month: string; kind: AssetKind; institution: string; label: string;
  currency: string; amount: number; amountTwd: number; asOf: string;
};
export type FxRate = { currency: string; rate: number; asOf: string };
export type AssetData = { available: boolean; rows: AssetRow[]; rates: FxRate[] };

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
