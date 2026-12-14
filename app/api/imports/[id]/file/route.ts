import { denyUnlessAuthorized } from '../../../../../lib/auth';
import { importFile } from '../../../../../lib/imports';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = denyUnlessAuthorized(request); if (denied) return denied;
  const { id } = await context.params;
  if (!/^[a-f0-9-]{36}$/.test(id)) return new Response('找不到原檔', { status: 404 });
  const file = await importFile(id).catch(() => null);
  if (!file) return new Response('找不到原檔', { status: 404 });
  return new Response(new Uint8Array(file.bytes), { headers: { 'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
}
