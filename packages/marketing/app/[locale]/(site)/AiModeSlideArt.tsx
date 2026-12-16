import { useLocale, useTranslations } from 'next-intl';

import { slideScreens } from './slideScreens';
import styles from './AiModeSlideArt.module.css';

const A = '/assets/v2/ai-mode';

// Copy: `v2.illustrations.aiMode`. The ids below are its keys.
const chips = [
  { id: 'today', icon: 'chip-calendar', removable: true },
  { id: 'category', icon: 'chip-hash', removable: false },
  { id: 'priority', icon: 'chip-fire', removable: false },
] as const;

/**
 * The "com ou sem IA" carousel slide (Figma section 515:20021, seven frames
 * of 2400 × 1352), built in HTML so it stays sharp and smooth on any screen.
 * While `playing`, it runs the prototype's story (8.8 s, looping): the camera
 * closes in on the control bar's mode switch, the switch goes from AI to
 * manual, and the bar opens into the manual task form. Otherwise it rests on
 * the first frame. The app screen behind is a picture of the app in the locale;
 * the control bar is real text. Decorative: the slide has its own label.
 */
export function AiModeSlideArt({ playing }: { playing: boolean }) {
  const t = useTranslations('v2.illustrations.aiMode');
  const screens = slideScreens(A, useLocale());
  return (
    <div className={styles.frame} data-playing={playing} aria-hidden="true">
      <div className={styles.art}>
        <span className={styles.noise} />

        <img
          className={styles.screen}
          src={`${screens}/screen.webp`}
          loading="lazy"
          alt=""
          width={3704}
          height={2160}
        />

        <div className={styles.bar}>
          <span className={styles.glow} />

          <div className={styles.inner}>
            {/* AI mode: one line to write in. */}
            <p className={styles.prompt}>{t('prompt')}</p>

            {/* Manual mode: the task form. */}
            <div className={styles.form}>
              <p className={styles.formTitle}>{t('title')}</p>
              <p className={styles.formDescription}>{t('description')}</p>
            </div>
            <div className={styles.chips}>
              {chips.map((chip) => (
                <span key={chip.id} className={styles.chip}>
                  <img src={`${A}/${chip.icon}.svg`} alt="" width={16} height={16} />
                  {t(chip.id)}
                  {chip.removable ? (
                    <img
                      className={styles.chipClose}
                      src={`${A}/chip-close.svg`}
                      alt=""
                      width={14}
                      height={14}
                    />
                  ) : null}
                </span>
              ))}
            </div>

            <div className={styles.actions}>
              <div className={styles.toggle}>
                <span className={styles.knob} />
                <span className={styles.mode}>
                  <img
                    className={`${styles.sparkles} ${styles.whenAi}`}
                    src={`${A}/sparkles-on.svg`}
                    alt=""
                    width={17.371}
                    height={16}
                  />
                  <img
                    className={`${styles.sparkles} ${styles.whenManual}`}
                    src={`${A}/sparkles-off.svg`}
                    alt=""
                    width={17.371}
                    height={16}
                  />
                </span>
                <span className={styles.mode}>
                  <img
                    className={`${styles.pencil} ${styles.whenAi}`}
                    src={`${A}/pencil-off.svg`}
                    alt=""
                    width={20}
                    height={20}
                  />
                  <img
                    className={`${styles.pencil} ${styles.whenManual}`}
                    src={`${A}/pencil-on.svg`}
                    alt=""
                    width={20}
                    height={20}
                  />
                </span>
              </div>

              {/* Send (AI) turns into "Criar Tarefa" (manual). */}
              <span className={styles.send}>
                <span className={styles.sendIcon}>
                  <span>
                    <img src={`${A}/send.svg`} alt="" width={20} height={20} />
                  </span>
                </span>
                <span className={styles.sendLabel}>
                  <span>{t('create')}</span>
                </span>
              </span>
            </div>
          </div>

          <span className={styles.strokeAi} />
          <span className={styles.strokeManual} />
        </div>
      </div>
    </div>
  );
}
