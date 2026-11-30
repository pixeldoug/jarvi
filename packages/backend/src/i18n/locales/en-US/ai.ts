import type ptBR from '../pt-BR/ai';
import type { CatalogShape } from '../../types';

const ai = {
  onboarding: {
    readyAck: "All set, I've created your first tasks.",
  },
  image: {
    unidentified: "Image received (couldn't make out what's in it).",
  },
  notes: {
    untitled: 'New note',
    taskDescription: 'Created from the note “{{title}}”.',
    nextStepsHeading: 'Next steps',
  },
  attachments: {
    fallbackName: 'file',
    unknownMimeType: 'unknown type',
    tooLarge: '[File "{{name}}" skipped: it is over the size limit]',
    image: '[Image received — "{{name}}"]: {{description}}',
    pdfNoText: "[PDF \"{{name}}\" received, but its text couldn't be extracted]",
    pdf: '[PDF — "{{name}}"]: {{text}}',
    audio: '[Transcribed audio — "{{name}}"]: {{text}}',
    document: '[Document — "{{name}}"]: {{text}}',
    unsupported: "[File \"{{name}}\" ({{mimeType}}) received — its content can't be read automatically]",
    failed: '[File "{{name}}" received, but something went wrong while processing it]',
  },
  webSearch: {
    queryRequired: 'query is required',
    noResults: 'The search returned no results.',
    noSummary: 'The search found sources but no usable summary.',
  },
  docPlaceholders: {
    image: '[image]',
    attachment: '[attachment]',
  },
} satisfies CatalogShape<typeof ptBR>;

export default ai;
