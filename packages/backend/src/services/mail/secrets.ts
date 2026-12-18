import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import type { MailConfig } from './providers';

export const nonce = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('base64url');

export function fingerprint(config: MailConfig, ...parts: string[]) {
  return createHmac('sha256', config.key)
    .update(JSON.stringify(['mail-index-v1', config.provider, ...parts])).digest('hex');
}

function aad(config: MailConfig, context: string[]) {
  return Buffer.from(JSON.stringify(['mail-v1', config.provider, config.clientId, ...context]));
}

export function seal(config: MailConfig, context: string[], value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', config.key, iv);
  cipher.setAAD(aad(config, context));
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return 'v1.' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function open(config: MailConfig, context: string[], value: string): unknown {
  if (!value.startsWith('v1.')) throw new Error('Invalid mail secret');
  const raw = Buffer.from(value.slice(3), 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', config.key, raw.subarray(0, 12));
  decipher.setAAD(aad(config, context));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString());
}
