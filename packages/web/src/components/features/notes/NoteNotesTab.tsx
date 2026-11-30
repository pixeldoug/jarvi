/**
 * NoteNotesTab — the user's own notes (rich text with slash commands).
 */

import { useTranslation } from 'react-i18next';
import { RichTextEditor } from '../../ui/RichTextEditor/RichTextEditor';

export interface NoteNotesTabProps {
  noteId: string;
  /** Latest doc JSON — must echo back exactly what onChange emitted */
  content: string;
  readOnly: boolean;
  autoFocus: boolean;
  onChange: (json: string) => void;
  onBlur: () => void;
}

export function NoteNotesTab({ noteId, content, readOnly, autoFocus, onChange, onBlur }: NoteNotesTabProps) {
  const { t } = useTranslation('notes');
  return (
    <RichTextEditor
      key={noteId}
      content={content}
      onChange={onChange}
      onBlur={onBlur}
      readOnly={readOnly}
      placeholder={t('notesTab.placeholder')}
      variant="document"
      ariaLabel={t('tabs.notes')}
      autoFocus={autoFocus && !readOnly}
    />
  );
}
