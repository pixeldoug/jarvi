import styles from './AiChatIllustration.module.css';

const A = '/assets/v2/ai-chat';

const actionIcons = ['copy', 'like', 'dislike', 'share', 'regenerate', 'more'];

/**
 * "Jarvi no ChatGPT" (Figma 391:24258), built in HTML so it stays sharp on
 * any screen. Decorative: a ChatGPT chat that hands two tasks to the Jarvi.
 */
export function AiChatIllustration({ className = '' }: { className?: string }) {
  return (
    <div
      className={`${styles.frame} ${className}`}
      role="img"
      aria-label="Uma conversa no ChatGPT que manda duas tarefas para a Jarvi"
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
            <p className={styles.userBubble}>
              Resuma nossa conversa sobre a mudança e coloca o que falta fazer na minha Jarvi.
            </p>
          </div>

          <p className={styles.answer}>
            A transferência no cartório já foi. Agora falta registrar o carro na sua cidade e trocar
            para a placa Mercosul.
          </p>

          <p className={styles.tasksTitle}>2 tarefas recomendadas</p>

          <ul className={styles.tasks}>
            <li>
              <img src={`${A}/checkbox.svg`} alt="" width={18} height={18} />
              Verificar transferência no Detran-SP
            </li>
            <li>
              <img src={`${A}/checkbox.svg`} alt="" width={18} height={18} />
              Agendar vistoria do carro
            </li>
          </ul>

          <p className={styles.question}>Quer que eu adicione direto na sua Jarvi?</p>

          <div className={styles.actions}>
            {actionIcons.map((icon) => (
              <img key={icon} src={`${A}/${icon}.svg`} alt="" width={20} height={20} />
            ))}
          </div>

          <div className={styles.composer}>
            <img src={`${A}/plus.svg`} alt="" width={20} height={20} />
            <span className={styles.placeholder}>Pergunte alguma coisa</span>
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
