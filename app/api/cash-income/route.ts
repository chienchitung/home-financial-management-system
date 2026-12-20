import { denyUnlessAuthorized } from '../../../lib/auth';
import { addCashIncome, deleteCashIncome, errorResponse } from '../../../lib/repository';
import { LedgerError } from '../../../lib/store';

export const dynamic = 'force-dynamic';

/** Records income received in cash: { month: 'YYYY-MM', label, amount } in whole NT$. */
export async function POST(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    const input = await request.json().catch(() => ({})) as { month?: unknown; label?: unknown; amount?: unknown };
    const month = typeof input.month === 'string' ? input.month : '';
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new LedgerError('請選擇月份。');
    const label = typeof input.label === 'string' ? input.label.trim() : '';
    if (!label || label.length > 40) throw new LedgerError('請填寫項目（40 字以內）。');
    const amount = Number(input.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 999_999_999) throw new LedgerError('金額請填正整數。');
    return Response.json({ id: await addCashIncome({ month, label, amount }) });
  } catch (error) { return errorResponse(error, 'Cash income save failed', '現金收入儲存失敗，請稍後再試。'); }
}

export async function DELETE(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    await deleteCashIncome(new URL(request.url).searchParams.get('id') ?? '');
    return Response.json({ ok: true });
  } catch (error) { return errorResponse(error, 'Cash income delete failed', '刪除失敗，請稍後再試。'); }
}
