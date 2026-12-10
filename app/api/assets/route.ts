import { denyUnlessAuthorized } from '../../../lib/auth';
import { errorResponse, loadAssets } from '../../../lib/repository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try { return Response.json(await loadAssets(), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) { return errorResponse(error, 'Assets read failed', '讀取資產資料失敗，請稍後再試。'); }
}
