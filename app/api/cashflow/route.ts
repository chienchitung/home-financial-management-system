import { denyUnlessAuthorized } from '../../../lib/auth';
import { errorResponse, loadCashflow } from '../../../lib/repository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try { return Response.json(await loadCashflow(), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) { return errorResponse(error, 'Cashflow read failed', '讀取收支資料失敗，請稍後再試。'); }
}
