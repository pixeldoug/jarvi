import { useTranslations } from 'next-intl';

import styles from './AiChatIllustration.module.css';

const A = '/assets/v2/ai-chat';

const actionIcons = ['copy', 'like', 'dislike', 'share', 'regenerate', 'more'];

/**
 * "Jarvi no ChatGPT" (Figma 391:24258), built in HTML so it stays sharp on
 * any screen. Decorative: a ChatGPT chat that hands two tasks to the Jarvi.
 */
export function AiChatIllustration({ className = '' }: { className?: string }) {
  const t = useTranslations('v2.illustrations.aiChat');
  return (
    <div
      className={`${styles.frame} ${className}`}
      role="img"
      aria-label={t('ariaLabel')}
    >
      <img className={styles.glowLeft} src={`${A}/glow-left.svg`} alt="" />
      <img className={styles.glowRight} src={`${A}/glow-right.svg`} alt="" />
      <img className={styles.background} src={`${A}/background.svg`} alt="" />

      <div className={styles.window} aria-hidden="true">
        <div className={styles.sidebar}>
          <img src="/assets/v2/logo-chatgpt.svg" alt="" width={29} height={29} className={styles.logo} />
          <div className={styles.sidebarItems}>
            <span />
            <span />
            <span />
          </div>
        </div>

        <div className={styles.conversation}>
          <div className={styles.userRow}>
            <p className={styles.userBubble}>{t('userMessage')}</p>
          </div>

          <p className={styles.answer}>{t('answer')}</p>

          <p className={styles.tasksTitle}>{t('tasksTitle')}</p>

          <ul className={styles.tasks}>
            <li>
              <img src={`${A}/checkbox.svg`} alt="" width={18} height={18} />
              {t('task1')}
            </li>
            <li>
              <img src={`${A}/checkbox.svg`} alt="" width={18} height={18} />
              {t('task2')}
            </li>
          </ul>

          <p className={styles.question}>{t('question')}</p>

          <div className={styles.actions}>
            {actionIcons.map((icon) => (
              <img key={icon} src={`${A}/${icon}.svg`} alt="" width={20} height={20} />
            ))}
          </div>

          <div className={styles.composer}>
            <img src={`${A}/plus.svg`} alt="" width={20} height={20} />
            <span className={styles.placeholder}>{t('placeholder')}</span>
            <img src={`${A}/microphone.svg`} alt="" width={20} height={20} />
            <span className={styles.voice}>
              <img src={`${A}/waveform.svg`} alt="" width={18} height={18} />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
