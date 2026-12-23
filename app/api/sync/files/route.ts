import { after } from 'next/server';
import { filesToUpload, readImport, receiveFile, verifySyncKey } from '../../../../lib/imports';
import { errorResponse } from '../../../../lib/repository';
import { LedgerError } from '../../../../lib/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Called by the Apps Script in the user's Drive with "Authorization: Bearer <sync key>".
 * JSON { files: [{ id, name }] } → { upload: [ids the ledger does not have], archive: [those only kept, not read] };
 * multipart { file, driveFileId, name } → stores the PDF and reads it in the background.
 */
export async function POST(request: Request) {
  if (!await verifySyncKey(request).catch(() => false)) return Response.json({ error: '同步金鑰無效，請到帳本「設定」重新建立。' }, { status: 401 });
  try {
    if (request.headers.get('content-type')?.includes('application/json')) {
      const body = await request.json().catch(() => ({})) as { files?: { id: string; name: string }[] };
      return Response.json(await filesToUpload(Array.isArray(body.files) ? body.files : []));
    }
    const form = await request.formData().catch(() => { throw new LedgerError('請上傳 PDF。'); });
    const file = form.get('file');
    if (!(file instanceof File)) throw new LedgerError('請上傳 PDF。');
    const driveFileId = typeof form.get('driveFileId') === 'string' ? String(form.get('driveFileId')).slice(0, 200) : null;
    // Apps Script mangles non-ASCII multipart file names, so the script also sends the name as a plain field.
    const name = typeof form.get('name') === 'string' ? String(form.get('name')) : null;
    const result = await receiveFile(file, driveFileId, name);
    if (result.needsReading) after(() => readImport(result.id));
    return Response.json({ id: result.id, received: true });
  } catch (error) { return errorResponse(error, 'Statement upload failed', '上傳失敗，請稍後再試。'); }
}
