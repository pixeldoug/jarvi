import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { slideScreens } from './slideScreens';
import styles from './ChatSlideArt.module.css';

const A = '/assets/v2/jarvi-chat';

/** A panel of the app: a picture, clipped to the panel's rounded shape. */
function Panel({
  screens,
  name,
  shape,
  width,
  height,
  children,
}: {
  /** Folder of the pictures for the locale. */
  screens: string;
  name: string;
  shape?: string;
  width: number;
  height: number;
  children?: ReactNode;
}) {
  return (
    <div className={`${styles.panel} ${shape ?? ''}`}>
      <img src={`${screens}/${name}.webp`} loading="lazy" alt="" width={width} height={height} />
      {children}
    </div>
  );
}

/**
 * The "conversa" carousel slide (Figma section 519:29542, five frames of
 * 2400 × 1352), built from layers so it stays sharp and smooth. While
 * `playing`, it runs the prototype's story (9.6 s, looping): the camera
 * closes in on a task's "talk to Jarvi" button, a tooltip and the cursor show
 * up, and the chat panel opens beside the task. Otherwise it rests on the
 * first frame. The panels are pictures of the app in the locale; the tooltip is
 * real text. Decorative: the slide has its own label.
 */
export function ChatSlideArt({ playing }: { playing: boolean }) {
  const t = useTranslations('v2.illustrations.jarviChat');
  const screens = slideScreens(A, useLocale());
  return (
    <div className={styles.frame} data-playing={playing} aria-hidden="true">
      <div className={styles.art}>
        <img
          className={styles.wallpaper}
          src={`${A}/wallpaper.webp`}
          loading="lazy"
          alt=""
          width={1960}
          height={1104}
        />

        <div className={styles.first}>
          <div className={styles.camera}>
            <Panel
              screens={screens}
              name="sidebar-1"
              shape={styles.sidebar1}
              width={65}
              height={992}
            />
            <Panel screens={screens} name="main-1" shape={styles.main1} width={1103} height={992} />
            <Panel
              screens={screens}
              name="detail-1"
              shape={styles.detail1}
              width={607}
              height={992}
            >
              <img
                className={styles.zoom}
                src={`${screens}/detail-zoom.webp`}
                loading="lazy"
                alt=""
                width={1766}
                height={1147}
              />
            </Panel>
          </div>

          <div className={styles.hint}>
            <div className={styles.tooltip}>
              {t('tooltip')}
              <img src={`${A}/tooltip-pointer.svg`} alt="" width={36.364} height={21.818} />
            </div>
            <img
              className={styles.cursor}
              src={`${A}/cursor.svg`}
              alt=""
              width={180.311}
              height={188.53}
            />
          </div>
        </div>

        <div className={styles.second}>
          <div className={styles.page}>
            <Panel
              screens={screens}
              name="sidebar-2"
              shape={styles.sidebar2}
              width={62}
              height={940}
            />
            <Panel screens={screens} name="main-2" shape={styles.main2} width={1109} height={940} />
          </div>
          <div className={styles.chat}>
            <span className={styles.chatEdge} />
            <Panel screens={screens} name="chat" width={509} height={936} />
          </div>
        </div>
      </div>
    </div>
  );
}
