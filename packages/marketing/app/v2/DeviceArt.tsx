import styles from './DeviceArt.module.css';

const I = '/assets/v2/devices';

type Task = {
  title: string;
  when?: string;
  priority?: 'high' | 'medium';
  repeat?: string;
  category?: string;
  whatsapp?: boolean;
};

type Group = { title: string; count: number; open: boolean; overdue?: boolean; tasks?: Task[] };

const groups: Group[] = [
  { title: 'Vencidas', count: 2, open: false, overdue: true },
  {
    title: 'Hoje',
    count: 3,
    open: true,
    tasks: [
      {
        title: 'Enviar proposta para o cliente',
        when: 'Hoje, 14:00',
        priority: 'high',
        category: 'Trabalho',
        whatsapp: true,
      },
      { title: 'Pagar conta de luz', when: 'Hoje', repeat: 'Todo mês', category: 'Pessoal' },
      { title: 'Ligar para o dentista', when: 'Hoje, 17:30' },
    ],
  },
  {
    title: 'Amanhã',
    count: 2,
    open: true,
    tasks: [
      {
        title: 'Reunião de planejamento com o time',
        when: 'Amanhã, 09:00',
        priority: 'medium',
        category: 'Trabalho',
      },
      { title: 'Comprar presente da Bia', when: 'Amanhã', category: 'Compras', whatsapp: true },
    ],
  },
  { title: 'Esta semana', count: 4, open: false },
  { title: 'Mais tarde', count: 6, open: false },
  { title: 'Caixa de entrada', count: 1, open: true, tasks: [{ title: 'Ler o livro que a Ana indicou' }] },
];

const filters = ['Todas', 'Caixa de entrada', 'Vencidas', 'Recorrentes'];

const tabs = [
  { label: 'Tarefas', icon: 'tab-tasks' },
  { label: 'Calendário', icon: 'tab-calendar' },
  { label: 'Notas', icon: 'tab-notes' },
  { label: 'Jarvi', icon: 'tab-jarvi' },
  { label: 'Ajustes', icon: 'tab-settings' },
];

function Icon({ name, size }: { name: string; size: number }) {
  return <img src={`${I}/${name}.svg`} alt="" width={size} height={size} className={styles.icon} />;
}

function TaskRow({ task }: { task: Task }) {
  return (
    <div className={styles.task}>
      <span className={styles.checkbox} />
      <div className={styles.taskBody}>
        <div className={styles.taskTitleRow}>
          {task.priority ? <Icon name={`priority-${task.priority}`} size={10.665} /> : null}
          <span className={styles.taskTitle}>{task.title}</span>
        </div>
        {task.when ? (
          <div className={styles.taskDetails}>
            <span>{task.when}</span>
            {task.repeat ? (
              <span className={styles.meta}>
                <Icon name="repeat" size={9.141} />
                {task.repeat}
              </span>
            ) : null}
            {task.category ? (
              <span className={styles.meta}>
                <Icon name="tag" size={9.141} />
                {task.category}
              </span>
            ) : null}
            {task.whatsapp ? <Icon name="whatsapp" size={9.903} /> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * iPhone with the task list and an Apple Watch on the "Toque e fale" screen
 * (Figma 425:30559, 592 × 600). The screens are HTML so they stay sharp; the
 * watch body and band are the Figma images.
 */
export function DeviceArt({ className = '' }: { className?: string }) {
  return (
    <div
      className={`${styles.frame} ${className}`}
      role="img"
      aria-label="A lista de tarefas da Jarvi no iPhone e o botão de falar no Apple Watch"
    >
      <div className={styles.art} aria-hidden="true">
        <img src={`${I}/bg-green.svg`} alt="" className={styles.background} />

        {/* iPhone */}
        <div className={styles.phone}>
          <div className={styles.screen}>
            <div className={styles.statusBar}>
              <span>9:41</span>
              <span className={styles.indicators}>
                <span className={styles.signal}>
                  <i style={{ height: 3.047 }} />
                  <i style={{ height: 4.571 }} />
                  <i style={{ height: 6.094 }} />
                  <i style={{ height: 7.618 }} />
                </span>
                <img src={`${I}/wifi.svg`} alt="" width={12.188} height={9.141} />
                <span className={styles.battery}>
                  <span className={styles.batteryBody}>
                    <i />
                  </span>
                  <span className={styles.batteryCap} />
                </span>
              </span>
            </div>

            <div className={styles.header}>
              <div className={styles.titleRow}>
                <div className={styles.titles}>
                  <span className={styles.screenTitle}>Tarefas</span>
                  <span className={styles.date}>domingo, 22 de novembro</span>
                </div>
                <span className={styles.newTask}>
                  <Icon name="plus" size={15.235} />
                </span>
              </div>
              <div className={styles.filters}>
                {filters.map((filter, index) => (
                  <span key={filter} className={`${styles.chip} ${index === 0 ? styles.chipActive : ''}`}>
                    {filter}
                  </span>
                ))}
                <span className={styles.chip}>
                  <Icon name="hash" size={9.141} />
                  Trabalho
                </span>
              </div>
            </div>

            <div className={styles.list}>
              {groups.map((group) => (
                <div key={group.title}>
                  <div className={styles.group}>
                    <Icon name={group.open ? 'caret-down' : 'caret-right'} size={10.665} />
                    <span className={`${styles.groupTitle} ${group.overdue ? styles.overdue : ''}`}>
                      {group.title}
                    </span>
                    <span className={styles.count}>{group.count}</span>
                  </div>
                  {group.tasks?.map((task) => (
                    <TaskRow key={task.title} task={task} />
                  ))}
                </div>
              ))}
            </div>

            <div className={styles.tabBar}>
              {tabs.map((tab, index) => (
                <span key={tab.label} className={`${styles.tab} ${index === 0 ? styles.tabActive : ''}`}>
                  <Icon name={tab.icon} size={18.282} />
                  {tab.label}
                </span>
              ))}
            </div>
            <span className={styles.homeIndicator} />
          </div>
        </div>

        {/* Apple Watch */}
        <div className={styles.watch}>
          <img src={`${I}/watch-band.png`} alt="" className={styles.band} />
          <div className={styles.watchCase}>
            <img src={`${I}/watch-body.svg`} alt="" className={styles.watchBody} />
            <img src={`${I}/watch-side-button.svg`} alt="" className={styles.sideButton} />
            <img src={`${I}/watch-crown-hole.svg`} alt="" className={styles.crownHole} />
            <img src={`${I}/watch-crown.svg`} alt="" className={styles.crown} />
          </div>
          <div className={styles.watchScreen}>
            <div className={styles.watchTitleBar}>
              <span>Jarvi</span>
              <span className={styles.watchTime}>9:41</span>
            </div>
            <div className={styles.watchContent}>
              <div className={styles.watchCenter}>
                <span className={styles.voiceButton}>
                  <img src={`${I}/microphone.svg`} alt="" width={38.681} height={38.681} />
                </span>
                <span className={styles.voiceLabel}>Toque e fale</span>
              </div>
              <div className={styles.watchChips}>
                <span className={`${styles.watchChip} ${styles.watchChipActive}`}>
                  Hoje <span>3</span>
                </span>
                <span className={styles.watchChip}>
                  Próximas <span>5</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
