/**
 * Twilio WhatsApp webhook entry point.
 *
 * Responsibilities (kept intentionally minimal — single source of truth for
 * intent detection is the unified agent; pending_task confirm/reject/update
 * lives only in the REST API — see pendingTaskController):
 *   1. Validate Twilio signature.
 *   2. ACK Twilio with empty TwiML so the request returns < 1s.
 *   3. Normalize the payload and enqueue it for the worker.
 *   4. Send a quick "Processando..." for text-only messages.
 *
 * NO routing on body content (sim/não/follow-up/auto-caption media) lives
 * here anymore — the agent creates tasks directly (`create_task`) based on
 * the message content.
 */
import { Request, Response } from 'express';
import {
  enqueueIncomingWhatsappMessage,
  getWhatsappSenderLocale,
  processIncomingWhatsappMessageDirect,
} from '../queues/whatsappQueue';
import { sendTextMessage } from '../services/whatsappService';
import { hasValidTwilioSignature } from '../utils/twilioSignature';
import { t } from '../i18n';

const normalizeWhatsappPhone = (value: string): string => {
  const cleaned = value.replace('whatsapp:', '').trim();
  const digits = cleaned.replace(/\D/g, '');
  return digits ? `+${digits}` : '';
};

export const receiveMessage = async (req: Request, res: Response): Promise<void> => {
  const signature = req.headers['x-twilio-signature'];

  if (!signature || typeof signature !== 'string') {
    res.sendStatus(401);
    return;
  }

  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) {
    res.sendStatus(500);
    return;
  }

  if (!hasValidTwilioSignature(req, signature, authToken, process.env.TWILIO_WEBHOOK_URL)) {
    res.sendStatus(401);
    return;
  }

  res.set('Content-Type', 'text/xml');
  res.send('<Response></Response>');

  void (async () => {
    try {
      const from = normalizeWhatsappPhone(String(req.body.From || ''));
      const body = String(req.body.Body || '').trim();
      const numMedia = Number.parseInt(String(req.body.NumMedia || '0'), 10);
      const mediaItems: Array<{ url: string; contentType: string; index: number }> = [];

      for (let index = 0; index < numMedia; index += 1) {
        const mediaUrl = req.body[`MediaUrl${index}`];
        const mediaContentType = req.body[`MediaContentType${index}`];
        if (typeof mediaUrl === 'string' && typeof mediaContentType === 'string') {
          mediaItems.push({ url: mediaUrl, contentType: mediaContentType, index });
        }
      }

      if (!from) return;

      const incomingMessagePayload = {
        from,
        content: body,
        mediaItems,
        messageSid: typeof req.body.MessageSid === 'string' ? req.body.MessageSid : null,
      };

      try {
        const { isFirstInBurst } = await enqueueIncomingWhatsappMessage(
          incomingMessagePayload,
        );
        // Quick acknowledgment for text-only messages so the user knows
        // we received the message while the agent processes (~2-4s).
        // Audio/image messages already display their own "⏳ Pensando..."
        // status from inside the worker.
        if (isFirstInBurst && numMedia === 0) {
          // In the sender's stored language (pt-BR for an unlinked number).
          getWhatsappSenderLocale(from)
            .then((locale) => sendTextMessage(from, t(locale, 'whatsapp.thinking')))
            .catch(() => {});
        }
      } catch (queueError) {
        console.error(
          'Failed to enqueue WhatsApp message. Falling back to direct processing:',
          {
            from,
            error: queueError instanceof Error ? queueError.message : String(queueError),
          },
        );
        await processIncomingWhatsappMessageDirect(incomingMessagePayload);
      }
    } catch (error) {
      console.error('Failed to process WhatsApp webhook payload:', error);
    }
  })();
};
