import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Secrets saved from the settings page are encrypted before they are stored, with a key derived
 * from AUTH_SECRET (or LEDGER_SETTINGS_SECRET), so a copy of the database alone does not reveal them.
 * Without either variable (local use without sign-in) a fixed key is used: obscured, not protected.
 */
function key(env: Record<string, string | undefined> = process.env) {
  const secret = env.LEDGER_SETTINGS_SECRET || env.AUTH_SECRET || 'household-ledger-local';
  return createHash('sha256').update('ledger-settings.' + secret).digest();
}

export function encryptSecret(value: string, env?: Record<string, string | undefined>) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(env), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

/** Returns undefined when the value cannot be read (for example after AUTH_SECRET changed). */
export function decryptSecret(stored: string, env?: Record<string, string | undefined>) {
  const [version, iv, tag, data] = stored.split('.');
  if (version !== 'v1' || !iv || !tag || !data) return undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(env), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch { return undefined; }
}

export type GeminiSettings = {
  /** Where the key in use comes from: saved on the settings page, a server variable, or none. */
  source: 'settings' | 'environment' | 'none';
  /** Last four characters of the key in use, to tell keys apart. */
  hint?: string;
  model: string;
  /** A saved key that can no longer be decrypted. */
  unreadable?: boolean;
};

export const keyHint = (value: string) => value.slice(-4);
export const validApiKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_\-.]{20,200}$/.test(value.trim());
