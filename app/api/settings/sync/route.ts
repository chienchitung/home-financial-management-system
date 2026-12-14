import { denyUnlessAuthorized } from '../../../../lib/auth';
import { createSyncKey, revokeSyncKey, syncStatus } from '../../../../lib/imports';
import { errorResponse } from '../../../../lib/repository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try { return Response.json(await syncStatus()); }
  catch (error) { return errorResponse(error, 'Sync status failed', '讀取同步設定失敗。'); }
}
/** Creates a new sync key; the response is the only time it is shown. */
export async function POST(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try { const key = await createSyncKey(); return Response.json({ key, ...await syncStatus() }, { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) { return errorResponse(error, 'Sync key failed', '建立同步金鑰失敗。'); }
}
export async function DELETE(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try { await revokeSyncKey(); return Response.json(await syncStatus()); }
  catch (error) { return errorResponse(error, 'Sync key revoke failed', '停用失敗。'); }
}
