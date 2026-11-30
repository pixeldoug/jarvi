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
  return (
    <>
      <div className={`${styles.page} ${styles.reminderTask}`}>
        <div className={styles.taskTitle}>
          <Checkbox />
          Pagar o DAS de novembro
        </div>
      </div>

      <div className={`${styles.popover} ${styles.reminderPopover}`}>
        <p className={styles.popoverLabel}>Me lembre</p>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Quando</span>
          <span className={styles.fieldValue}>Um dia antes</span>
          <img src={`${I}/caret-down.svg`} alt="" width={13} height={13} />
        </div>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Por onde</span>
          <img src={`${I}/caret-down.svg`} alt="" width={13} height={13} />
        </div>
      </div>

      <div className={`${styles.channel} ${styles.channelCall}`}>
        <img src={`${I}/phone.svg`} alt="" width={12} height={12} />
        Ligação
      </div>
      <div className={`${styles.channel} ${styles.channelWhatsapp}`}>
        <img src={`${I}/whatsapp.svg`} alt="" width={13} height={13} />
        WhatsApp
      </div>
    </>
  );
}

function Recurrence() {
  return (
    <>
      <div className={`${styles.page} ${styles.recurrenceTask}`}>
        <div className={styles.taskTitle}>
          <Checkbox />
          Regar plantas
        </div>
        <div className={styles.chips}>
          <span className={styles.chip}>
            <img src={`${I}/hash.svg`} alt="" width={14} height={14} />
            Data
          </span>
          <span className={styles.chip}>
            <img src={`${I}/hash.svg`} alt="" width={14} height={14} />
            Lembretes
          </span>
          <span className={`${styles.chip} ${styles.chipActive}`}>
            <img src={`${I}/repeat.svg`} alt="" width={14} height={14} />
            Diariamente
            <img src={`${I}/x.svg`} alt="" width={11} height={11} />
          </span>
        </div>
      </div>

      <div className={`${styles.popover} ${styles.recurrencePopover}`}>
        <p className={styles.popoverLabel}>Repetir</p>
        <div className={`${styles.option} ${styles.optionSelected}`}>
          <span>Diariamente</span>
          <img src={`${I}/check.svg`} alt="" width={13} height={13} />
        </div>
        <div className={styles.option}>Semanalmente</div>
        <div className={styles.option}>Mensalmente</div>
        <div className={styles.option}>Personalizado</div>
      </div>
    </>
  );
}

function AiEdit() {
  return (
    <>
      <div className={`${styles.page} ${styles.editPage} ${styles.editBefore}`}>
        <p className={styles.editLabel}>Antes</p>
        <p className={styles.editStruck}>
          precisamo mandar as nota fiscal de outubro ate sexta e ve o DAS
        </p>
      </div>

      <div className={`${styles.page} ${styles.editPage} ${styles.editAfter}`}>
        <p className={`${styles.editLabel} ${styles.editLabelAfter}`}>Depois</p>
        <p className={styles.editHighlight}>
          Precisamos mandar as notas fiscais de outubro até sexta e ver o DAS.
        </p>
      </div>

      <div className={styles.grammarPill}>
        <img src={`${I}/magic-wand.svg`} alt="" width={11.19} height={10.58} />
        Corrigir gramática
      </div>
    </>
  );
}
