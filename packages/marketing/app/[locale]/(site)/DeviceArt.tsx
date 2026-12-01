import { useTranslations } from 'next-intl';

import styles from './DeviceArt.module.css';

const I = '/assets/v2/devices';

// Copy: `v2.illustrations.devices`. The ids below are its keys.

type TaskId = 'proposal' | 'electricity' | 'dentist' | 'planning' | 'gift' | 'book';
type CategoryId = 'work' | 'personal' | 'shopping';

type Task = {
  id: TaskId;
  /** Shows `tasks.<id>.when` (only tasks that have one). */
  when?: boolean;
  priority?: 'high' | 'medium';
  repeatMonthly?: boolean;
  category?: CategoryId;
  whatsapp?: boolean;
};

type GroupId = 'overdue' | 'today' | 'tomorrow' | 'thisWeek' | 'later' | 'inbox';

type Group = { id: GroupId; count: number; open: boolean; overdue?: boolean; tasks?: Task[] };

const groups: Group[] = [
  { id: 'overdue', count: 2, open: false, overdue: true },
  {
    id: 'today',
    count: 3,
    open: true,
    tasks: [
      { id: 'proposal', when: true, priority: 'high', category: 'work', whatsapp: true },
      { id: 'electricity', when: true, repeatMonthly: true, category: 'personal' },
      { id: 'dentist', when: true },
    ],
  },
  {
    id: 'tomorrow',
    count: 2,
    open: true,
    tasks: [
      { id: 'planning', when: true, priority: 'medium', category: 'work' },
      { id: 'gift', when: true, category: 'shopping', whatsapp: true },
    ],
  },
  { id: 'thisWeek', count: 4, open: false },
  { id: 'later', count: 6, open: false },
  { id: 'inbox', count: 1, open: true, tasks: [{ id: 'book' }] },
];

const filters = ['all', 'inbox', 'overdue', 'recurring'] as const;

const tabs = [
  { id: 'tasks', icon: 'tab-tasks' },
  { id: 'calendar', icon: 'tab-calendar' },
  { id: 'notes', icon: 'tab-notes' },
  { id: 'jarvi', icon: 'tab-jarvi' },
  { id: 'settings', icon: 'tab-settings' },
] as const;

function Icon({ name, size }: { name: string; size: number }) {
  return <img src={`${I}/${name}.svg`} alt="" width={size} height={size} className={styles.icon} />;
}

function TaskRow({ task }: { task: Task }) {
  const t = useTranslations('v2.illustrations.devices');
  return (
    <div className={styles.task}>
      <span className={styles.checkbox} />
      <div className={styles.taskBody}>
        <div className={styles.taskTitleRow}>
          {task.priority ? <Icon name={`priority-${task.priority}`} size={10.665} /> : null}
          <span className={styles.taskTitle}>{t(`tasks.${task.id}.title`)}</span>
        </div>
        {task.when ? (
          <div className={styles.taskDetails}>
            <span>{t(`tasks.${task.id}.when` as 'tasks.proposal.when')}</span>
            {task.repeatMonthly ? (
              <span className={styles.meta}>
                <Icon name="repeat" size={9.141} />
                {t('repeatMonthly')}
              </span>
            ) : null}
            {task.category ? (
              <span className={styles.meta}>
                <Icon name="tag" size={9.141} />
                {t(`categories.${task.category}`)}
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
  const t = useTranslations('v2.illustrations.devices');
  return (
    <div
      className={`${styles.frame} ${className}`}
      role="img"
      aria-label={t('ariaLabel')}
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
                  <span className={styles.screenTitle}>{t('screenTitle')}</span>
                  <span className={styles.date}>{t('date')}</span>
                </div>
                <span className={styles.newTask}>
                  <Icon name="plus" size={15.235} />
                </span>
              </div>
              <div className={styles.filters}>
                {filters.map((filter, index) => (
                  <span key={filter} className={`${styles.chip} ${index === 0 ? styles.chipActive : ''}`}>
                    {t(`filters.${filter}`)}
                  </span>
                ))}
                <span className={styles.chip}>
                  <Icon name="hash" size={9.141} />
                  {t('categories.work')}
                </span>
              </div>
            </div>

            <div className={styles.list}>
              {groups.map((group) => (
                <div key={group.id}>
                  <div className={styles.group}>
                    <Icon name={group.open ? 'caret-down' : 'caret-right'} size={10.665} />
                    <span className={`${styles.groupTitle} ${group.overdue ? styles.overdue : ''}`}>
                      {t(`groups.${group.id}`)}
                    </span>
                    <span className={styles.count}>{group.count}</span>
                  </div>
                  {group.tasks?.map((task) => (
                    <TaskRow key={task.id} task={task} />
                  ))}
                </div>
              ))}
            </div>

            <div className={styles.tabBar}>
              {tabs.map((tab, index) => (
                <span key={tab.id} className={`${styles.tab} ${index === 0 ? styles.tabActive : ''}`}>
                  <Icon name={tab.icon} size={18.282} />
                  {t(`tabs.${tab.id}`)}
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
                <span className={styles.voiceLabel}>{t('voiceLabel')}</span>
              </div>
              <div className={styles.watchChips}>
                <span className={`${styles.watchChip} ${styles.watchChipActive}`}>
                  {t('watchToday')} <span>3</span>
                </span>
                <span className={styles.watchChip}>
                  {t('watchUpcoming')} <span>5</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
