import { denyUnlessAuthorized } from '../../../../../lib/auth';
import { GeminiError, readBill } from '../../../../../lib/gemini';
import { errorResponse, geminiConfig, loadAttachment } from '../../../../../lib/repository';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Reads a stored bill photo with Gemini. Without a key it answers { skipped: true } so the page falls back to typing. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  try {
    const { id } = await context.params;
    const config = await geminiConfig();
    if (!config.apiKey) return Response.json({ skipped: true });
    const image = await loadAttachment(id).catch(() => null);
    if (!image) return Response.json({ error: '照片不存在，請重新上傳。' }, { status: 404 });
    if (!image.type.startsWith('image/')) return Response.json({ skipped: true });
    try {
      const reading = await readBill({ apiKey: config.apiKey, model: config.model, image, base: process.env.GEMINI_API_BASE?.trim() || undefined });
      return Response.json({ reading });
    } catch (error) {
      if (error instanceof GeminiError) return Response.json({ error: error.message }, { status: 502 });
      throw error;
    }
  } catch (error) { return errorResponse(error, 'Bill reading failed', '辨識失敗，請對照照片填寫。'); }
}
