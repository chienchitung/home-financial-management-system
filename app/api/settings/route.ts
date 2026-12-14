import { denyUnlessAuthorized } from '../../../lib/auth';
import { checkKey, GeminiError } from '../../../lib/gemini';
import { errorResponse, geminiConfig, saveGeminiSettings } from '../../../lib/repository';
import { validApiKey } from '../../../lib/settings';
import { LedgerError } from '../../../lib/store';

export const dynamic = 'force-dynamic';
const base = () => process.env.GEMINI_API_BASE?.trim() || undefined;

/** Never returns the key itself: only where it comes from and its last four characters. */
export async function GET(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try { return Response.json({ gemini: (await geminiConfig()).settings }); }
  catch (error) { return errorResponse(error, 'Settings load failed', '讀取設定失敗，請稍後再試。'); }
}

/** Saves a new key and/or model after checking that Google accepts them. */
export async function PUT(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    const input = await request.json().catch(() => ({})) as { geminiApiKey?: unknown; geminiModel?: unknown };
    const apiKey = typeof input.geminiApiKey === 'string' && input.geminiApiKey.trim() ? input.geminiApiKey.trim() : undefined;
    if (apiKey !== undefined && !validApiKey(apiKey)) throw new LedgerError('API key 格式不正確，請重新貼上。');
    const model = typeof input.geminiModel === 'string' ? input.geminiModel.trim() : undefined;
    if (model !== undefined && model !== '' && !/^[a-z0-9][a-z0-9.-]{1,60}$/.test(model)) throw new LedgerError('模型名稱格式不正確。');
    const current = await geminiConfig();
    const keyToCheck = apiKey ?? current.apiKey;
    if (!keyToCheck) throw new LedgerError('請先貼上 Gemini API key。');
    try { await checkKey({ apiKey: keyToCheck, model: model || current.model, base: base() }); }
    catch (error) { if (error instanceof GeminiError) throw new LedgerError(error.message); throw error; }
    await saveGeminiSettings({ apiKey, model: model === undefined ? undefined : model || null });
    return Response.json({ gemini: (await geminiConfig()).settings });
  } catch (error) { return errorResponse(error, 'Settings save failed', '設定儲存失敗，請稍後再試。'); }
}

/** Removes the saved key (a GEMINI_API_KEY server variable, if any, then applies again). */
export async function DELETE(request: Request) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    await saveGeminiSettings({ apiKey: null });
    return Response.json({ gemini: (await geminiConfig()).settings });
  } catch (error) { return errorResponse(error, 'Settings delete failed', '移除失敗，請稍後再試。'); }
}
