import type { Bill, Schedule, Snapshot, MonthlyTotal } from './model';
export const monthNumber = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
export const shiftMonth = (month: string, delta: number) => {
  const serial = monthNumber(month) + delta;
  return `${Math.floor(serial / 12)}-${String(((serial % 12) + 12) % 12 + 1).padStart(2, '0')}`;
};
export function taipeiToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export function isExpected(schedule: Schedule, month: string) {
  const elapsed = monthNumber(month) - monthNumber(schedule.startMonth);
  return elapsed >= 0 && (!schedule.endMonth || month <= schedule.endMonth) && elapsed % schedule.interval === 0;
}
export function checklist(data: Snapshot, month: string) {
  return (data.schedules ?? []).filter(schedule => isExpected(schedule, month)).map(schedule => ({
    ...schedule,
    bill: data.bills.find(bill => !bill.voidedOn && bill.scheduleId === schedule.id && bill.month === month),
    draft: data.drafts.find(draft => draft.scheduleId === schedule.id && draft.month === month),
  }));
}
export function summarize(data: Snapshot, month: string): MonthlyTotal {
  const bills = data.bills.filter(bill => !bill.voidedOn && bill.month === month && bill.source !== 'bank');
  const salary = data.entries.find(entry => entry.kind === 'income' && entry.date.startsWith(month))?.amount ?? data.salary;
  const investment = data.investments?.[month]?.amount ?? null;
  const dividends = data.investments?.[month]?.dividends ?? null;
  const billsComplete = !!data.completedMonths?.[month] && checklist(data, month).every(item => item.bill)
    && !data.drafts.some(draft => draft.source !== 'bank' && draft.month === month);
  const expenses = bills.filter(bill => !bill.coveredByCard).reduce((sum, bill) => sum + bill.amount, 0);
  const income = salary + (dividends ?? 0);
  return { income, expenses, investment, dividends, salary, billsComplete, hasBills: bills.length > 0,
    salaryReceived: !!data.salaryReceipts?.[month],
    balance: billsComplete && investment !== null && dividends !== null ? income - expenses - investment : null };
}
/** A bill still waiting for money to leave: not paid, not covered by a card, and something is actually due. */
export const needsPayment = (bill: Bill) => !bill.voidedOn && !bill.paidOn && !bill.coveredByCard && bill.amount > 0;
/**
 * Auto-debit bills the bank has (or should have) paid: a matching debit was found, or the debit date has passed.
 * `matches` maps a bill id to the date of a matching bank debit.
 */
export function autoSettleCandidates(data: Snapshot, today: string, matches: Record<string, string> = {}) {
  return data.bills.filter(bill => needsPayment(bill) && bill.autoDebit && !!bill.due && (bill.due <= today || !!matches[bill.id]));
}
export const money = (amount: number) => 'NT$ ' + new Intl.NumberFormat('zh-TW').format(amount);

export type BreakdownRow = { id: string; label: string; amount: number; previous?: number };
/**
 * A month's confirmed bills split into credit cards and household bills (water, power, gas…), largest first.
 * Household bills already paid on a card are left out: their money is inside that card's bill.
 * `previous` is the same household bill's last earlier amount, to spot a bill that jumped.
 */
export function billBreakdown(data: Snapshot, month: string) {
  const live = data.bills.filter(bill => !bill.voidedOn && bill.source !== 'bank');
  const row = (bill: Bill): BreakdownRow => ({ id: bill.id, amount: bill.amount,
    label: bill.source === 'card' ? bill.title.replace(/(信用卡|卡費)$/, '').trim() || bill.title : bill.title });
  const sameBill = (a: Bill, b: Bill) => a.scheduleId ? a.scheduleId === b.scheduleId : a.title === b.title;
  const order = (a: BreakdownRow, b: BreakdownRow) => b.amount - a.amount || a.label.localeCompare(b.label, 'zh-TW');
  const inMonth = live.filter(bill => bill.month === month);
  const cards = inMonth.filter(bill => bill.source === 'card').map(row).sort(order);
  const household = inMonth.filter(bill => bill.source !== 'card' && !bill.coveredByCard).map(bill => {
    const earlier = live.filter(other => other.month < month && other.source !== 'card' && sameBill(bill, other))
      .sort((a, b) => b.month.localeCompare(a.month))[0];
    return { ...row(bill), ...(earlier ? { previous: earlier.amount } : {}) };
  }).sort(order);
  const total = (rows: BreakdownRow[]) => rows.reduce((sum, item) => sum + item.amount, 0);
  return { cards, household, cardTotal: total(cards), householdTotal: total(household), total: total(cards) + total(household) };
}
