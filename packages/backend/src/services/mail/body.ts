import { Parser } from 'htmlparser2';
import { z } from 'zod';

export interface MailBody {
  text: string;
  receivedAt: Date;
}

// Bound decoded HTTP responses too (Content-Length may be absent or compressed).
export async function readJson(response: Response, limit = 2 * 1024 * 1024): Promise<unknown> {
  if (!response.body) throw new Error('Empty response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error('Response too large');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const skip = new Set(['head', 'script', 'style', 'svg', 'blockquote', 'template', 'noscript', 'iframe', 'object']);
const blocks = new Set(['br', 'p', 'div', 'li', 'tr', 'td', 'hr']);

// Never create a DOM, follow links, render markup or load external resources.
function htmlText(html: string) {
  const parts: string[] = [];
  let hidden = 0;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (hidden || skip.has(name) || 'hidden' in attrs || attrs['aria-hidden'] === 'true' ||
          attrs.class?.split(/\s+/).includes('gmail_quote')) hidden++;
      else if (blocks.has(name)) parts.push('\n');
    },
    ontext(text) { if (!hidden) parts.push(text); },
    onclosetag(name) {
      if (hidden) hidden--;
      else if (blocks.has(name)) parts.push('\n');
    },
  });
  parser.end(html);
  return parts.join('');
}

// Best effort only. The consent notice still warns about personal data.
// Drop common credential lines and remove link targets (including query tokens).
const sensitiveLine = /\b(?:password|passcode|senha|otp|bearer|api[ _-]?key|verification code|código de (?:acesso|verificação|segurança))\b/i;

export function redact(text: string) {
  if (sensitiveLine.test(text)) return '';
  return text.replace(/(?:https?:\/\/|www\.)\S+/gi, '[link]')
    .replace(/[^\s@]{1,64}@[^\s@]+/g, '[email]');
}

function excerpt(value: string) {
  const lines: string[] = [];
  let length = 0;
  for (const raw of value.split(/[\r\n]+/)) {
    const clean = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    if (/^(?:--$|[-_]{4,}|(?:On|Em) .{1,300} (?:wrote|escreveu):$|(?:From|De): )/i.test(clean)) break;
    if (clean.startsWith('>')) continue;
    const line = redact(clean);
    if (!line) continue;
    lines.push(line);
    length += line.length + 1;
    if (length > 6000) break;
  }
  return lines.join('\n').slice(0, 6000).replace(/[\uD800-\uDBFF]$/, '');
}

const partSchema = z.object({
  mimeType: z.string(),
  filename: z.string().optional(),
  headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
  body: z.object({ attachmentId: z.string().optional(), data: z.string().optional() }).optional(),
  parts: z.array(z.unknown()).optional(),
});

function inlineText(raw: unknown, depth = 0): { plain: boolean; text: string } | null {
  if (depth > 8) return null;
  const part = partSchema.parse(raw);
  if (part.filename || part.body?.attachmentId || part.headers?.some(h =>
    h.name.toLowerCase() === 'content-disposition' && /^\s*attachment/i.test(h.value))) return null;
  const mime = part.mimeType.toLowerCase();
  if (mime.startsWith('multipart/')) {
    let fallback = null;
    for (const child of part.parts ?? []) {
      const candidate = inlineText(child, depth + 1);
      if (candidate?.plain || (candidate && mime !== 'multipart/alternative')) return candidate;
      fallback ??= candidate;
    }
    return fallback;
  }
  if (!part.body?.data || !['text/plain', 'text/html'].includes(mime)) return null;
  const decoded = Buffer.from(part.body.data, 'base64url').toString('utf8');
  const plain = mime === 'text/plain';
  const text = excerpt(plain ? decoded : htmlText(decoded));
  return text ? { plain, text } : null;
}

export function gmailBody(raw: unknown): MailBody {
  const { payload, internalDate } = z.object({
    internalDate: z.string().regex(/^\d{1,13}$/), payload: z.unknown(),
  }).parse(raw);
  return { text: inlineText(payload)?.text ?? '', receivedAt: new Date(Number(internalDate)) };
}

export function graphBody(raw: unknown): MailBody {
  const { receivedDateTime, body } = z.object({
    receivedDateTime: z.iso.datetime({ offset: true }),
    body: z.object({ contentType: z.enum(['text', 'html']), content: z.string() }),
  }).parse(raw);
  return {
    text: excerpt(body.contentType === 'html' ? htmlText(body.content) : body.content),
    receivedAt: new Date(receivedDateTime),
  };
}
