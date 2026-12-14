/** Reads a photographed bill with the Gemini API. The caller supplies the key; nothing here stores it. */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export type BillReading = { title?: string; amount?: number; due?: string; month?: string };
type Fetch = typeof fetch;

export class GeminiError extends Error {}

const modelPath = (model: string) => {
  if (!/^[a-z0-9][a-z0-9.-]{1,60}$/.test(model)) throw new GeminiError('模型名稱格式不正確。');
  return `models/${model}`;
};

const PROMPT = `這是一張台灣的帳單照片（例如水費、電費、瓦斯費、電信費、信用卡帳單或繳費單）。
請讀出：
- title：帳單名稱，用簡短中文，例如「台灣自來水」「台電電費」「中華電信」「台新信用卡」。
- amount：本期應繳總金額（新台幣，整數，不含逗號）。信用卡帳單請用「本期應繳總額」，不是最低應繳。
- due：繳款截止日，格式 YYYY-MM-DD；民國年請換算成西元（例如 115 年 = 2026 年）。
- month：這張帳單所屬月份 YYYY-MM（帳單月份或計費期間的月份）。
看不清楚或照片上沒有的欄位請填 null，不要猜。`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING', nullable: true },
    amount: { type: 'NUMBER', nullable: true },
    due: { type: 'STRING', nullable: true },
    month: { type: 'STRING', nullable: true },
  },
  required: ['title', 'amount', 'due', 'month'],
};

function failure(status: number, body: string) {
  if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(body)) return new GeminiError('Gemini API key 無效，請到設定重新輸入。');
  if (status === 401 || status === 403) return new GeminiError('Gemini API key 沒有權限，請確認 key 是否正確或已啟用。');
  if (status === 404) return new GeminiError('找不到這個 Gemini 模型，請到設定換一個模型名稱。');
  if (status === 429) return new GeminiError('Gemini 用量已達上限，請稍後再試。');
  return new GeminiError(`Gemini 回應錯誤（${status}），請稍後再試。`);
}

const validDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
};

/** Keeps only well-formed fields from the model's answer. */
export function parseReading(text: string): BillReading {
  let data: Record<string, unknown>;
  try { data = JSON.parse(text); } catch { throw new GeminiError('無法讀懂 Gemini 的回覆。'); }
  if (!data || typeof data !== 'object') throw new GeminiError('無法讀懂 Gemini 的回覆。');
  const reading: BillReading = {};
  if (typeof data.title === 'string' && data.title.trim()) reading.title = data.title.trim().slice(0, 100);
  const amount = typeof data.amount === 'string' ? Number(data.amount.replace(/[,\s]/g, '')) : data.amount;
  if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0 && amount <= 999999999) reading.amount = Math.round(amount);
  if (validDate(data.due)) reading.due = data.due;
  if (typeof data.month === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(data.month)) reading.month = data.month;
  return reading;
}

/** One structured-output call: a file plus instructions in, the model's JSON text out. */
async function generateJson(options: { apiKey: string; model?: string; file: { type: string; bytes: Buffer }; prompt: string; schema: object; fetch?: Fetch; base?: string; timeoutMs?: number; maxOutputTokens?: number }) {
  const call = options.fetch ?? fetch;
  const response = await call(`${options.base ?? GEMINI_BASE}/${modelPath(options.model || DEFAULT_GEMINI_MODEL)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': options.apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [
        { inline_data: { mime_type: options.file.type, data: options.file.bytes.toString('base64') } },
        { text: options.prompt },
      ] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: options.schema,
        ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}) },
    }),
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  }).catch(error => { throw new GeminiError(error?.name === 'TimeoutError' ? 'Gemini 回應逾時，請稍後再試。' : '連不上 Gemini，請稍後再試。'); });
  const body = await response.text();
  if (!response.ok) throw failure(response.status, body);
  let result: { candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[] };
  try { result = JSON.parse(body); } catch { throw new GeminiError('無法讀懂 Gemini 的回覆。'); }
  const candidate = result.candidates?.[0];
  if (candidate?.finishReason === 'MAX_TOKENS') throw new GeminiError('文件內容太長，Gemini 沒有讀完。');
  const text = candidate?.content?.parts?.map(part => part.text ?? '').join('') ?? '';
  if (!text) throw new GeminiError('Gemini 沒有回傳內容，可能檔案無法辨識。');
  return text;
}

export async function readBill(options: { apiKey: string; model?: string; image: { type: string; bytes: Buffer }; fetch?: Fetch; base?: string }): Promise<BillReading> {
  return parseReading(await generateJson({ ...options, file: options.image, prompt: PROMPT, schema: SCHEMA }));
}

/** Reads every transaction of a statement PDF; the caller validates the result (lib/statements.ts). */
export async function readStatementPdf(options: { apiKey: string; model?: string; pdf: Buffer; name: string; prompt: string; schema: object; fetch?: Fetch; base?: string }): Promise<unknown> {
  const text = await generateJson({ ...options, file: { type: 'application/pdf', bytes: options.pdf }, prompt: options.prompt.replace('{{name}}', options.name),
    timeoutMs: 55_000, maxOutputTokens: 65_536 });
  try { return JSON.parse(text); } catch { throw new GeminiError('無法讀懂 Gemini 的回覆。'); }
}

/** Confirms the key works with the model, without sending any bill. */
export async function checkKey(options: { apiKey: string; model?: string; fetch?: Fetch; base?: string }) {
  const call = options.fetch ?? fetch;
  const response = await call(`${options.base ?? GEMINI_BASE}/${modelPath(options.model || DEFAULT_GEMINI_MODEL)}`, {
    headers: { 'x-goog-api-key': options.apiKey }, signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw new GeminiError('連不上 Gemini，請稍後再試。'); });
  if (!response.ok) throw failure(response.status, await response.text());
}
