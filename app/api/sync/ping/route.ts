import { after } from 'next/server';
import { readImport, unreadImports, verifySyncKey } from '../../../../lib/imports';
import { errorResponse, loadLedger } from '../../../../lib/repository';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** The script's daily check-in: settles auto-debit bills and finishes any file whose reading was cut short. */
export async function POST(request: Request) {
  if (!await verifySyncKey(request).catch(() => false)) return Response.json({ error: '同步金鑰無效，請到帳本「設定」重新建立。' }, { status: 401 });
  try {
    await loadLedger();
    const pending = await unreadImports();
    if (pending[0]) after(() => readImport(pending[0]));
    return Response.json({ ok: true });
  } catch (error) { return errorResponse(error, 'Sync ping failed', '同步失敗，請稍後再試。'); }
}
