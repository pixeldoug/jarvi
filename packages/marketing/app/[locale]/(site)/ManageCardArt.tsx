import { useTranslations } from 'next-intl';

import styles from './ManageCardArt.module.css';

const I = '/assets/v2/cards';

export type ManageCardKind = 'lembretes' | 'recorrencia' | 'edicao';

/**
 * The little app mockups on the "Gerencie sem esforço" cards (Figma 372:6091,
 * 372:6121, 372:6155), in HTML so they stay sharp. Positions are in the
 * 344 × 380 card's coordinates; rotated pieces are placed by their centre.
 */
export function ManageCardArt({ kind }: { kind: ManageCardKind }) {
  return (
    <div className={styles.art} aria-hidden="true">
      {kind === 'lembretes' ? <Reminders /> : null}
      {kind === 'recorrencia' ? <Recurrence /> : null}
      {kind === 'edicao' ? <AiEdit /> : null}
    </div>
  );
}

function Checkbox() {
  return <span className={styles.checkbox} />;
}

function Reminders() {
  const t = useTranslations('v2.illustrations.manage');
  return (
    <>
      <div className={`${styles.page} ${styles.reminderTask}`}>
        <div className={styles.taskTitle}>
          <Checkbox />
          {t('reminderTask')}
        </div>
      </div>

      <div className={`${styles.popover} ${styles.reminderPopover}`}>
        <p className={styles.popoverLabel}>{t('remindMe')}</p>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t('when')}</span>
          <span className={styles.fieldValue}>{t('dayBefore')}</span>
          <img src={`${I}/caret-down.svg`} alt="" width={13} height={13} />
        </div>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t('via')}</span>
          <img src={`${I}/caret-down.svg`} alt="" width={13} height={13} />
        </div>
      </div>

      <div className={`${styles.channel} ${styles.channelCall}`}>
        <img src={`${I}/phone.svg`} alt="" width={12} height={12} />
        {t('call')}
      </div>
      <div className={`${styles.channel} ${styles.channelWhatsapp}`}>
        <img src={`${I}/whatsapp.svg`} alt="" width={13} height={13} />
        WhatsApp
      </div>
    </>
  );
}

function Recurrence() {
  const t = useTranslations('v2.illustrations.manage');
  return (
    <>
      <div className={`${styles.page} ${styles.recurrenceTask}`}>
        <div className={styles.taskTitle}>
          <Checkbox />
          {t('recurrenceTask')}
        </div>
        <div className={styles.chips}>
          <span className={styles.chip}>
            <img src={`${I}/hash.svg`} alt="" width={14} height={14} />
            {t('date')}
          </span>
          <span className={styles.chip}>
            <img src={`${I}/hash.svg`} alt="" width={14} height={14} />
            {t('reminders')}
          </span>
          <span className={`${styles.chip} ${styles.chipActive}`}>
            <img src={`${I}/repeat.svg`} alt="" width={14} height={14} />
            {t('daily')}
            <img src={`${I}/x.svg`} alt="" width={11} height={11} />
          </span>
        </div>
      </div>

      <div className={`${styles.popover} ${styles.recurrencePopover}`}>
        <p className={styles.popoverLabel}>{t('repeat')}</p>
        <div className={`${styles.option} ${styles.optionSelected}`}>
          <span>{t('daily')}</span>
          <img src={`${I}/check.svg`} alt="" width={13} height={13} />
        </div>
        <div className={styles.option}>{t('weekly')}</div>
        <div className={styles.option}>{t('monthly')}</div>
        <div className={styles.option}>{t('custom')}</div>
      </div>
    </>
  );
}

function AiEdit() {
  const t = useTranslations('v2.illustrations.manage');
  return (
    <>
      <div className={`${styles.page} ${styles.editPage} ${styles.editBefore}`}>
        <p className={styles.editLabel}>{t('before')}</p>
        <p className={styles.editStruck}>{t('beforeText')}</p>
      </div>

      <div className={`${styles.page} ${styles.editPage} ${styles.editAfter}`}>
        <p className={`${styles.editLabel} ${styles.editLabelAfter}`}>{t('after')}</p>
        <p className={styles.editHighlight}>{t('afterText')}</p>
      </div>

      <div className={styles.grammarPill}>
        <img src={`${I}/magic-wand.svg`} alt="" width={11.19} height={10.58} />
        {t('fixGrammar')}
      </div>
    </>
  );
}
