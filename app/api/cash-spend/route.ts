import { denyUnlessAuthorized } from '../../../lib/auth';
import { addCashSpend, deleteCashSpend, errorResponse } from '../../../lib/repository';
import { LedgerError } from '../../../lib/store';

export const dynamic = 'force-dynamic';

/** Records a large purchase paid in cash: { month: 'YYYY-MM', label, amount, fromBank } in whole NT$. */
export async function POST(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    const input = await request.json().catch(() => ({})) as { month?: unknown; label?: unknown; amount?: unknown; fromBank?: unknown };
    const month = typeof input.month === 'string' ? input.month : '';
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new LedgerError('請選擇月份。');
    const label = typeof input.label === 'string' ? input.label.trim() : '';
    if (!label || label.length > 40) throw new LedgerError('請填寫項目（40 字以內）。');
    const amount = Number(input.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 999_999_999) throw new LedgerError('金額請填正整數。');
    return Response.json({ id: await addCashSpend({ month, label, amount, fromBank: input.fromBank !== false }) });
  } catch (error) { return errorResponse(error, 'Cash spend save failed', '現金支出儲存失敗，請稍後再試。'); }
}

export async function DELETE(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    await deleteCashSpend(new URL(request.url).searchParams.get('id') ?? '');
    return Response.json({ ok: true });
  } catch (error) { return errorResponse(error, 'Cash spend delete failed', '刪除失敗，請稍後再試。'); }
}
