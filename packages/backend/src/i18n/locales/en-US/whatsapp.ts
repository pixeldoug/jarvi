import type ptBR from '../pt-BR/whatsapp';
import type { CatalogShape } from '../../types';

const whatsapp = {
  thinking: 'Thinking...',
  unlinkedNumber:
    "❌ This number isn't linked to a Jarvi account yet. Go to Apps in Jarvi to connect it.",
  emptyMessage: "Send me a message or a file and I'll help you out!",
  proRequired:
    'Creating tasks on WhatsApp is part of the Jarvi Pro plan. 💜\n\nYou can keep using Jarvi for free in the app, and subscribe to Pro whenever you like: {{url}}',
  subscriptionRequired:
    'To use Jarvi on WhatsApp, your account needs an active Pro trial or subscription. 💜\n\nCheck yours at: {{url}}',
  errors: {
    tooLarge:
      "⚠️ That's too much for me to handle in one go. Try sending a smaller file or image. 🙏",
    rateLimited:
      "⚠️ I'm getting a lot of messages right now and hit a temporary limit. Try again in a moment. 🙏",
    generic: '⚠️ I had trouble processing your message just now. Try again in a few seconds.',
  },
  markers: {
    audio: '[Transcribed audio]: {{text}}',
    image: '[Image received]: {{text}}',
    pdf: '[PDF document]: {{text}}',
    mediaFailed: "[{{label}} not processed]: I couldn't download or read this file.",
    systemNoteMediaFailed:
      '[System note: failed to process {{labels}} — tell the user if relevant.]',
    mediaLabels: {
      audio: 'audio',
      image: 'image',
      file: 'file',
    },
  },
  onboardingWelcome: {
    nameFallback: 'there',
  },
  onboardingRescue: {
    body: "Hi! It's Jarvi 💜 Your account is ready.\n\nJust send me anything you need to do or remember.\n\nI'll keep track of it all here, and later, if you want, you can organize it on your computer.",
  },
  taskConfirmation: {
    title: '🤖 *Got it! Want me to create this task?*',
    priority: {
      low: 'Low priority',
      medium: 'Medium priority',
      high: 'High priority',
    },
    reply: 'Reply *yes* to confirm or *no* to cancel.',
  },
} satisfies CatalogShape<typeof ptBR>;

export default whatsapp;
