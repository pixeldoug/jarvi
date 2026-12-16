import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';

import { slideScreens } from './slideScreens';
import styles from './ThemeSlideArt.module.css';

const A = '/assets/v2/themes';

const later = [2, 3, 4, 5, 6] as const;

/**
 * The "tema" carousel slide (Figma section 519:27340): the same screen on six
 * wallpapers, light and dark in turn. Each frame is a picture of the whole
 * slide at twice its size, so it stays sharp; while `playing` they cross-fade
 * as in the prototype (10.2 s, looping). Otherwise it rests on the first one.
 * The pictures follow the locale.
 * Frames 2 to 6 are only fetched once the slide is `near` the one on screen.
 * Decorative: the slide has its own label.
 */
export function ThemeSlideArt({ playing, near }: { playing: boolean; near: boolean }) {
  const screens = slideScreens(A, useLocale());
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (near) setWanted(true);
  }, [near]);

  return (
    <div className={styles.frame} data-playing={playing} aria-hidden="true">
      <img src={`${screens}/theme-1.webp`} loading="lazy" alt="" width={1960} height={1104} draggable={false} />
      {wanted
        ? later.map((frame) => (
            <img
              key={frame}
              className={`${styles.later} ${styles[`frame${frame}`]}`}
              src={`${screens}/theme-${frame}.webp`}
              alt=""
              width={1960}
              height={1104}
              draggable={false}
            />
          ))
        : null}
    </div>
  );
}
