import type { ComponentType } from 'react';
import type { IconProps } from '@phosphor-icons/react';
import { NoteIcon } from '../components/ui/icons';
import whatsappIcon from '../assets/icons/whatsapp.svg';
import gmailIcon from '../assets/icons/gmail.svg';
import googleCalendarIcon from '../assets/icons/google-calendar.png';
import { Task } from '../contexts/TaskContext';
import { i18n } from '../i18n';

export interface TaskAppSource {
  name: string;
  /** App logo (image URL) */
  icon?: string;
  /** Phosphor icon, for sources inside Jarvi (no logo) */
  Icon?: ComponentType<IconProps>;
  /** Note the task came from: the chip opens it */
  noteId?: string;
}

/**
 * Derives the external app source from a task, used to render the app chip.
 * Returns null if the task was not created from an external app.
 * Call it while rendering: the "Nota" name follows the current language.
 */
export function getTaskAppSource(task: Task): TaskAppSource | null {
  if (task.source === 'notes') {
    // The note was deleted: no link left to show.
    return task.source_note_id ? { name: i18n.t('taskDetails:source.note'), Icon: NoteIcon, noteId: task.source_note_id } : null;
  }
  if (task.source === 'outlook') {
    return { name: i18n.t('apps:catalog.outlook-mail.name'), icon: '/icons/apps/outlook.svg' };
  }
  if (task.source === 'gmail') {
    return { name: 'Gmail', icon: gmailIcon };
  }
  // A Google Calendar event shown as a task
  if (task.source === 'google_calendar') {
    return { name: 'Google Calendar', icon: googleCalendarIcon };
  }
  if (task.source === 'whatsapp' || task.original_whatsapp_content) {
    return { name: 'Whatsapp', icon: whatsappIcon };
  }
  if (import.meta.env.DEV && !task.source) {
    return { name: 'Whatsapp', icon: whatsappIcon };
  }
  return null;
}
