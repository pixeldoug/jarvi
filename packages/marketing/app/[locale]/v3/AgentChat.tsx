import { useTranslations } from 'next-intl';
import { DotsThree } from '@phosphor-icons/react';

import styles from './AgentChat.module.css';

const ICONS = '/assets/v2/ai-chat';
const LOGOS = '/assets/v3';

// Shown, not chosen: the assistants that can work with the reader's list.
const AGENTS = [
  { name: 'ChatGPT', logo: 'chatgpt' },
  { name: 'Claude', logo: 'claude', tile: styles.claudeTile },
  { name: 'Grokbot', logo: 'grokbot' },
  { name: 'Muse', logo: 'muse' },
  { name: 'Gemini', logo: 'gemini' },
];

/**
 * A chat drawn like the one on the current site ("Jarvi no ChatGPT",
 * `AiChatIllustration`), under the logos of the assistants. The first task it
 * adds is the note the hands hold.
 * Drawn in units of --g, one pixel of the 620-wide window; the caller sets it.
 */
export function AgentChat({ className = '' }: { className?: string }) {
  const t = useTranslations('v3.agents');
  const tw = useTranslations('v2.illustrations.aiChat');
  return (
    <div className={`${styles.chat} ${className}`}>
      <ul className={styles.agents} aria-label={t('agentsLabel')}>
        {AGENTS.map(({ name, logo, tile = '' }) => (
          <li key={name}>
            <span className={tile}>
              <img src={`${LOGOS}/logo-${logo}.svg`} alt="" />
            </span>
            {name}
          </li>
        ))}
        <li>
          <span className={styles.moreTile}>
            <DotsThree weight="bold" aria-hidden="true" />
          </span>
          {t('more')}
        </li>
      </ul>

      <div className={styles.window} role="group" aria-label={t('chatWindow')}>
        <div className={styles.sidebar} aria-hidden="true">
          <img src={`${LOGOS}/logo-chatgpt.svg`} alt="" />
          <span />
          <span />
          <span />
        </div>
        <div className={styles.conversation}>
          <p className={styles.ask}>{t('ask')}</p>
          <p>{t('answer')}</p>
          <p className={styles.tasksTitle}>{t('tasksTitle')}</p>
          <ul className={styles.tasks}>
            {(['task1', 'task2'] as const).map((key) => (
              <li key={key}>
                <img src={`${ICONS}/checkbox.svg`} alt="" />
                <span>{t(key)}</span>
              </li>
            ))}
          </ul>
          <p>{t('done')}</p>
          <div className={styles.actions} aria-hidden="true">
            {['copy', 'like', 'dislike', 'share', 'regenerate', 'more'].map((icon) => (
              <img key={icon} src={`${ICONS}/${icon}.svg`} alt="" />
            ))}
          </div>
          <div className={styles.composer} aria-hidden="true">
            <img src={`${ICONS}/plus.svg`} alt="" />
            <span>{tw('placeholder')}</span>
            <img src={`${ICONS}/microphone.svg`} alt="" />
            <i>
              <img src={`${ICONS}/waveform.svg`} alt="" />
            </i>
          </div>
        </div>
      </div>
    </div>
  );
}
