import { denyUnlessAuthorized } from '../../../lib/auth';
import { listImports } from '../../../lib/imports';
import { errorResponse } from '../../../lib/repository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try { return Response.json(await listImports()); }
  catch (error) { return errorResponse(error, 'Import list failed', '讀取待確認對帳單失敗。'); }
}
