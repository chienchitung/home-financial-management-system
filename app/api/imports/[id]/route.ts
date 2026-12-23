import { currentUser, denyUnlessAuthorized } from '../../../../lib/auth';
import { decideImport, editImport, listImports, retryImport, type ImportEdit } from '../../../../lib/imports';
import { errorResponse } from '../../../../lib/repository';
import { LedgerError } from '../../../../lib/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** { action: 'import' | 'skip' | 'retry' }, or { action: 'edit', changes }, on one received statement; answers with the updated list. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    const { id } = await context.params;
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new LedgerError('找不到這份對帳單。');
    const { action, changes } = await request.json().catch(() => ({})) as { action?: string; changes?: unknown };
    if (action === 'retry') await retryImport(id);
    else if (action === 'edit') {
      if (!changes || typeof changes !== 'object') throw new LedgerError('沒有要修改的內容。');
      const { statementMonth, amountDue, dueDate } = changes as Record<string, unknown>;
      const edit: ImportEdit = {
        ...(typeof statementMonth === 'string' ? { statementMonth } : {}),
        ...(typeof amountDue === 'number' ? { amountDue } : {}),
        ...(typeof dueDate === 'string' ? { dueDate } : {}) };
      if (!Object.keys(edit).length) throw new LedgerError('沒有要修改的內容。');
      await editImport(id, edit);
    }
    else if (action === 'import' || action === 'skip') await decideImport(id, action, currentUser(request)?.email ?? null);
    else throw new LedgerError('無法識別此操作。');
    return Response.json(await listImports());
  } catch (error) { return errorResponse(error, 'Import decision failed', '處理失敗，請稍後再試。'); }
}
