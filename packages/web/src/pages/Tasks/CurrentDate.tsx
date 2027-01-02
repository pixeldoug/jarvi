import { useEffect, useState } from 'react';
import { useFormat } from '../../i18n';
import styles from './Tasks.module.css';

/** Today's date, written out, in the header of the "Tarefas" list. */
export function CurrentDate({ crowded = false }: {
  /** The header also has labelled buttons (Recap, Filter), so the long date needs a wider panel */
  crowded?: boolean;
}) {
  const { formatDate } = useFormat();
  const [now, setNow] = useState(() => new Date());

  // A tab left open overnight (or a machine waking up) moves on to the new day.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow((previous) => {
        const next = new Date();
        return next.toDateString() === previous.toDateString() ? previous : next;
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Narrow panels get the short form, so the page title is not cut.
  return (
    <span className={`${styles.currentDate} ${crowded ? styles.currentDateCrowded : ''}`}>
      <span className={styles.currentDateLong}>{formatDate(now, 'longDate')}</span>
      <span className={styles.currentDateShort}>{formatDate(now, 'dayMonth')}</span>
    </span>
  );
}
