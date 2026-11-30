import styles from './NoteWindow.module.css';

const I = '/assets/v2/note';

const steps = [
  { title: 'Ligar para a minha mãe', chip: 'Amanhã' },
  { title: 'Voltar à academia', chip: 'Terça' },
  { title: 'Desligar o celular às 23h', chip: 'Todo dia', repeat: true },
];

/**
 * "Reflexão da semana" note (Figma 372:6282), built in HTML so it stays sharp:
 * a voice note summarised by the Jarvi, with next steps ready to become tasks.
 */
export function NoteWindow({ className = '' }: { className?: string }) {
  return (
    <div
      className={`${styles.window} ${className}`}
      role="img"
      aria-label="Uma nota de voz resumida pela Jarvi, com os próximos passos prontos para virar tarefa"
    >
      <div className={styles.titleBar} aria-hidden="true">
        <img src={`${I}/traffic-lights.svg`} alt="" width={47} height={11} />
      </div>

      <div className={styles.page} aria-hidden="true">
        <p className={styles.title}>Reflexão da semana</p>

        <div className={styles.toolbar}>
          <div className={styles.tabs}>
            <span className={`${styles.tab} ${styles.tabActive}`}>
              <img src={`${I}/summary.svg`} alt="" width={16} height={16} />
              Resumo
            </span>
            <span className={styles.tabIcon}>
              <img src={`${I}/file-text.svg`} alt="" width={16} height={17} className={styles.fileIcon} />
            </span>
            <span className={styles.tabIcon}>
              <span className={styles.subtitles}>
                <i />
                <i />
                <i />
              </span>
            </span>
          </div>
          <span className={`${styles.chip} ${styles.chipDate}`}>
            <img src={`${I}/calendar.svg`} alt="" width={13} height={13} />
            26 Nov
            <img src="/assets/v2/cards/x.svg" alt="" width={11} height={11} />
          </span>
          <span className={`${styles.chip} ${styles.chipTag}`}>
            <img src={`${I}/hash.svg`} alt="" width={13} height={13} />
            Pessoal
          </span>
        </div>

        <p className={styles.summary}>
          Semana corrida: dormi pouco, deixei a academia de lado e adiei a ligação para a minha mãe.
          Quero manhãs mais calmas.
        </p>

        <div className={styles.steps}>
          <div className={styles.stepsHeader}>
            <p className={styles.stepsTitle}>Próximos passos</p>
            <span className={styles.addButton}>
              <img src={`${I}/list-checks.svg`} alt="" width={15} height={15} />
              Adicionar à minha lista de tarefas
            </span>
          </div>
          {steps.map((step) => (
            <div key={step.title} className={styles.step}>
              <span className={styles.checkbox} />
              <span className={styles.stepTitle}>{step.title}</span>
              <span className={`${styles.stepChip} ${step.repeat ? styles.stepChipIcon : ''}`}>
                {step.repeat ? <img src={`${I}/repeat.svg`} alt="" width={13} height={13} /> : null}
                {step.chip}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className={styles.fade} aria-hidden="true" />

      <div className={styles.promptBar} aria-hidden="true">
        <span className={styles.promptPlaceholder}>Pergunte algo sobre esta nota…</span>
        <img src={`${I}/paperclip.svg`} alt="" width={16} height={16} />
        <span className={styles.promptSpacer} />
        <span className={styles.recording}>
          <img src={`${I}/wave.svg`} alt="" width={27.5} height={2.5} />
          00:05
          <span className={styles.stop}>
            <i />
            Parar
          </span>
        </span>
        <span className={styles.send}>
          <img src={`${I}/paper-plane.svg`} alt="" width={16} height={16} />
        </span>
      </div>
    </div>
  );
}
