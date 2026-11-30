import { useTranslation } from 'react-i18next';
import { Chip } from '../../../ui';
import type { ChatMode } from '../../../../hooks/useChatStream';
import styles from './AIChatPanel.module.css';

/**
 * Suggestion chips per mode. Only catalog keys live here: the label is
 * resolved in render and is also the text sent to the chat, so the AI gets
 * it in the user's language.
 */
const SKILLS_BY_MODE = {
  task: [
    'skills.task.detail',
    'skills.task.subtasks',
    'skills.task.improveDescription',
    'skills.task.spelling',
    'skills.task.suggestCategory',
  ],
  general: [
    'skills.general.planDay',
    'skills.general.whatNow',
    'skills.general.captureIdea',
    'skills.general.amILate',
    'skills.general.summarizeWeek',
  ],
  note: [
    'skills.note.nextStepTasks',
    'skills.note.decisions',
    'skills.note.summarize',
    'skills.note.openItems',
  ],
} as const satisfies Record<ChatMode, readonly string[]>;

interface SkillChipsProps {
  mode: ChatMode;
  onSelect: (skill: string) => void;
}

export function SkillChips({ mode, onSelect }: SkillChipsProps) {
  const { t } = useTranslation('chat');
  const skills = SKILLS_BY_MODE[mode].map((key) => t(key));

  return (
    <div className={styles.skillChips}>
      {skills.map((skill) => (
        <Chip
          key={skill}
          label={skill}
          size="medium"
          interactive
          onClick={() => onSelect(skill)}
        />
      ))}
    </div>
  );
}
