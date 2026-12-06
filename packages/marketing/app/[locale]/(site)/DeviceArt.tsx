import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import styles from './DeviceArt.module.css';

const I = '/assets/v2/devices';

// Copy: `v2.illustrations.devices`. The ids below are its keys.

type TaskId = 'proposal' | 'electricity' | 'dentist' | 'planning' | 'gift' | 'book';

type Task = { id: TaskId; priority?: 'high' | 'medium' };

type GroupId = 'overdue' | 'today' | 'tomorrow' | 'thisWeek' | 'later' | 'inbox';

/** A closed group shows how many tasks it holds; an open one lists them. */
type Group = { id: GroupId; count?: number; tasks?: Task[] };

const groups: Group[] = [
  { id: 'overdue', count: 2 },
  {
    id: 'today',
    tasks: [{ id: 'proposal', priority: 'high' }, { id: 'electricity' }, { id: 'dentist' }],
  },
  { id: 'tomorrow', tasks: [{ id: 'planning', priority: 'medium' }, { id: 'gift' }] },
  { id: 'thisWeek', count: 4 },
  { id: 'later', count: 6 },
  { id: 'inbox', tasks: [{ id: 'book' }] },
];

const filters = ['all', 'inbox', 'overdue', 'recurring'] as const;

const tabs = ['tab-tasks', 'tab-notes', 'tab-apps', 'tab-chats'] as const;

function Icon({ name, size }: { name: string; size: number }) {
  return <img src={`${I}/${name}.svg`} alt="" width={size} height={size} className={styles.icon} />;
}

function TaskRow({ task }: { task: Task }) {
  const t = useTranslations('v2.illustrations.devices');
  return (
    <div className={styles.task}>
      <span className={styles.checkbox} />
      <div className={styles.taskTitleRow}>
        {task.priority ? (
          <span className={styles.priority}>
            <Icon name={`priority-${task.priority}`} size={10.657} />
          </span>
        ) : null}
        <span className={styles.taskTitle}>{t(`tasks.${task.id}`)}</span>
      </div>
      <span className={styles.taskMore}>
        <Icon name="task-more" size={15.224} />
      </span>
    </div>
  );
}

/**
 * iPhone with the task list and an Apple Watch on the "Toque e fale" screen
 * (Figma 425:30559, 592 × 600). The screens are HTML so they stay sharp; the
 * watch body and band are the Figma images. The frame cuts the phone a little
 * above the prompt bar, so what sits under it in Figma (suggestions, home
 * indicator) is not drawn.
 */
export function DeviceArt({ className = '' }: { className?: string }) {
  const t = useTranslations('v2.illustrations.devices');
  const frameRef = useRef<HTMLDivElement | null>(null);
  // The phone slides in once, the first time the art shows on screen.
  const [entrance, setEntrance] = useState<'idle' | 'waiting' | 'playing'>('idle');

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof IntersectionObserver === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    setEntrance('waiting');
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setEntrance('playing');
        observer.disconnect();
      },
      { threshold: 0.35 },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={frameRef}
      className={`${styles.frame} ${className}`}
      role="img"
      aria-label={t('ariaLabel')}
      data-entrance={entrance}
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
                  <i style={{ height: 3.045 }} />
                  <i style={{ height: 4.567 }} />
                  <i style={{ height: 6.09 }} />
                  <i style={{ height: 7.612 }} />
                </span>
                <img src={`${I}/wifi.svg`} alt="" width={12.179} height={9.134} />
                <span className={styles.battery}>
                  <span className={styles.batteryBody}>
                    <i />
                  </span>
                  <span className={styles.batteryCap} />
                </span>
              </span>
            </div>

            <div className={styles.header}>
              <div className={styles.actions}>
                <span className={styles.roundButton}>
                  <Icon name="views" size={16.746} />
                </span>
                <div className={styles.profile}>
                  <img src={`${I}/avatar.jpg`} alt="" className={styles.avatar} />
                  <span className={styles.profileName}>{t('userName')}</span>
                </div>
                <span className={styles.roundButton}>
                  <Icon name="more" size={16.746} />
                </span>
              </div>
              <span className={styles.screenTitle}>{t('screenTitle')}</span>
              <div className={styles.filters}>
                {filters.map((filter, index) => (
                  <span key={filter} className={`${styles.chip} ${index === 0 ? styles.chipActive : ''}`}>
                    {t(`filters.${filter}`)}
                  </span>
                ))}
                <span className={styles.chip}>
                  <Icon name="hash" size={9.134} />
                  {t('workList')}
                </span>
              </div>
            </div>

            <div className={styles.list}>
              {groups.map((group) => (
                <div key={group.id}>
                  <div className={styles.group}>
                    <span className={styles.groupToggle}>
                      <Icon name={group.tasks ? 'caret-down' : 'caret-right'} size={12.179} />
                    </span>
                    <span className={styles.groupLabel}>
                      {t(`groups.${group.id}`)}
                      {group.count ? <span className={styles.count}>({group.count})</span> : null}
                    </span>
                    <span className={styles.groupLine} />
                  </div>
                  {group.tasks?.map((task) => (
                    <TaskRow key={task.id} task={task} />
                  ))}
                </div>
              ))}
            </div>

            <div className={styles.promptBar}>
              <span className={styles.promptInput}>{t('promptPlaceholder')}</span>
              <span className={styles.promptAttach}>
                <Icon name="paperclip" size={15.224} />
              </span>
              <span className={styles.promptSend}>
                <Icon name="send" size={15.224} />
              </span>
            </div>

            <div className={styles.tabBar}>
              {tabs.map((tab, index) => (
                <span key={tab} className={`${styles.tab} ${index === 0 ? styles.tabActive : ''}`}>
                  <Icon name={tab} size={18.269} />
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Apple Watch */}
        <div className={styles.watch}>
          <img src={`${I}/watch-band.png`} alt="" className={styles.band} />
          <div className={styles.watchCase}>
            <img src={`${I}/watch-body.svg`} alt="" className={styles.watchBody} />
            {/* Black glass over the body: rim, glass, edge highlights. */}
            <span className={styles.glassRim} />
            <span className={styles.glass} />
            <span className={styles.glassMatte}>
              <img src={`${I}/watch-matte.png`} alt="" />
            </span>
            <span className={styles.glassScreen} />
            <img src={`${I}/watch-side-button.svg`} alt="" className={styles.sideButton} />
            <img
              src={`${I}/watch-side-button-overlay.svg`}
              alt=""
              className={`${styles.sideButton} ${styles.sideButtonOverlay}`}
            />
            <img
              src={`${I}/watch-side-button-light.svg`}
              alt=""
              className={`${styles.sideButton} ${styles.sideButtonLight}`}
            />
            <img src={`${I}/watch-crown-hole.svg`} alt="" className={styles.crownHole} />
            <img src={`${I}/watch-crown.svg`} alt="" className={styles.crown} />
            <span className={styles.crownShade} />
            <img src={`${I}/watch-crown-base.svg`} alt="" className={styles.crownBase} />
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
