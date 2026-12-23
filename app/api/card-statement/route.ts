import { denyUnlessAuthorized } from '../../../lib/auth';
import { cardStatement } from '../../../lib/imports';
import { errorResponse } from '../../../lib/repository';
import { LedgerError } from '../../../lib/store';

export const dynamic = 'force-dynamic';

/** ?title=玉山信用卡&month=2026-11 → the statement lines behind that card bill and a link to its PDF. */
export async function GET(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    const params = new URL(request.url).searchParams;
    const title = (params.get('title') ?? '').trim(); const month = params.get('month') ?? '';
    if (!title || title.length > 100 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new LedgerError('請指定帳單名稱與月份。');
    return Response.json(await cardStatement(title, month));
  } catch (error) { return errorResponse(error, 'Card statement failed', '讀取帳單明細失敗。'); }
}
