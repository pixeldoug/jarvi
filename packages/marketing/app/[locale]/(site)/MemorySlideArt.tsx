import { Brain, DotsThree, PencilSimpleLine, X } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';

import styles from './MemorySlideArt.module.css';

// Copy: `v2.illustrations.memory`. The ids below are its keys.
const menu = ['profile', 'subscription', 'apps', 'memory'] as const;

const likes = ['like1', 'like2', 'like3'] as const;

const values = ['value1', 'value2'] as const;

/**
 * The "memória" carousel slide: the account dialog on its Memory page, drawn
 * in HTML at 2400 × 1352 and scaled to the slide, so the text is sharp and
 * follows the locale. The wallpaper behind is a picture. Still: it has no
 * animation. Decorative: the slide has its own label.
 */
export function MemorySlideArt() {
  const t = useTranslations('v2.illustrations.memory');
  return (
    <div className={styles.frame} aria-hidden="true">
      <img src="/assets/v2/memory/wallpaper.webp" alt="" loading="lazy" draggable={false} />

      <div className={styles.art}>
        <div className={styles.dialog}>
          <div className={styles.menu}>
            <p className={styles.account}>{t('account')}</p>
            {menu.map((item) => (
              <div
                key={item}
                className={`${styles.menuItem} ${item === 'memory' ? styles.menuItemActive : ''}`}
              >
                {item === 'memory' ? <Brain size={27} /> : null}
                {t(item)}
              </div>
            ))}
          </div>

          <div className={styles.page}>
            <X className={styles.close} size={39} />

            <p className={styles.title}>{t('memory')}</p>
            <p className={styles.subtitle}>{t('subtitle')}</p>
            <p className={styles.intro}>{t('intro')}</p>

            <div className={styles.setting}>
              <span className={styles.toggle} />
              <div className={styles.settingText}>
                <p className={styles.settingTitle}>{t('settingTitle')}</p>
                <p className={styles.settingDescription}>{t('settingDescription')}</p>
              </div>
              <DotsThree className={styles.more} size={36} weight="bold" />
            </div>

            <div className={styles.card}>
              <p className={styles.heading}>{t('profileTitle')}</p>
              <p className={styles.body}>{t('profileBody')}</p>

              <p className={`${styles.heading} ${styles.headingNext}`}>{t('mindsetTitle')}</p>
              <ul className={styles.list}>
                <li>
                  {t('likes')}
                  <ul>
                    {likes.map((item) => (
                      <li key={item}>{t(item)}</li>
                    ))}
                  </ul>
                </li>
                <li>
                  {t('values')}
                  <ul>
                    {values.map((item) => (
                      <li key={item}>{t(item)}</li>
                    ))}
                  </ul>
                </li>
              </ul>

              <span className={styles.edit}>
                <PencilSimpleLine size={32} />
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
