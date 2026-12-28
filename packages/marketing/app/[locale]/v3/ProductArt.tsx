'use client';

import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslations } from 'next-intl';
import {
  ArrowLeft,
  ArrowsClockwise,
  Bug,
  CalendarBlank,
  CaretDown,
  CaretRight,
  Check,
  Checks,
  Copy,
  DotsThreeVertical,
  Fire,
  FunnelSimple,
  Hash,
  Kanban,
  Lightbulb,
  ListChecks,
  MagnifyingGlass,
  Note,
  PaperPlaneRight,
  Paperclip,
  PencilSimple,
  Play,
  Plus,
  SidebarSimple,
  Sparkle,
  SquaresFour,
  Stop,
  Subtitles,
  Sun,
  Waveform,
  X,
} from '@phosphor-icons/react';

import { celebrateTask, preloadTaskSound } from './celebrateTask';
import { NoteIcon, SummaryIcon } from './NoteIcons';
import styles from './ProductArt.module.css';
import { useNoteStory, type NoteStage } from './useNoteStory';
import { useTaskDemo, type TaskHandle } from './useTaskDemo';

/* The Jarvi app drawn in HTML so it stays sharp at every size. Everything is
   measured in `--p` (one app pixel), set by the page. */

const A = '/assets/v3';

type Source = keyof typeof SOURCES;
type Category = 'home' | 'personal' | 'health' | 'work';

const SOURCES = {
  calendar: { name: 'Google Calendar', logo: 'logo-google-agenda.webp' },
  gmail: { name: 'Gmail', logo: 'logo-gmail.svg' },
  whatsapp: { name: 'WhatsApp', logo: 'logo-whatsapp-balao.svg' },
  chatgpt: { name: 'ChatGPT', logo: 'logo-chatgpt.svg' },
  claude: { name: 'Claude', logo: 'logo-claude-laranja.svg' },
};

function SourceChip({ source }: { source: Source }) {
  const { name, logo } = SOURCES[source];
  return (
    <span className={`${styles.chip} ${styles.source}`}>
      <img src={`${A}/${logo}`} alt="" width={18} height={18} />
      <span>{name}</span>
    </span>
  );
}

type TaskRowProps = {
  name: string;
  when?: string;
  urgent?: boolean;
  source?: Source;
  category?: string;
  ref?: Ref<TaskHandle>;
};

/** A task that can really be checked off, with the app's sound and confetti. */
function TaskRow({ name, when, urgent, source, category, ref }: TaskRowProps) {
  const [done, setDone] = useState(false);
  const [popping, setPopping] = useState(false);
  const rowRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLSpanElement>(null);

  useImperativeHandle(ref, () => {
    const row = rowRef.current!;
    const box = boxRef.current!;
    const set = (next: boolean) => {
      setPopping(next);
      setDone(next);
    };
    return {
      row,
      box,
      check: () => {
        celebrateTask(box, { silent: true });
        set(true);
      },
      uncheck: () => set(false),
    };
  }, []);

  const toggle = () => {
    if (!done && boxRef.current) celebrateTask(boxRef.current);
    setPopping(!done);
    setDone(!done);
  };

  return (
    <button
      ref={rowRef}
      type="button"
      role="checkbox"
      aria-checked={done}
      className={`${styles.task} ${done ? styles.taskDone : ''} ${popping ? styles.taskPop : ''}`}
      onClick={toggle}
    >
      <span ref={boxRef} className={styles.box}>
        <Check weight="bold" />
      </span>
      {when ? <span className={`${styles.chip} ${styles.when}`}>{when}</span> : null}
      {urgent ? <Fire weight="fill" className={styles.urgent} /> : null}
      <span className={styles.taskName}>
        <span>{name}</span>
      </span>
      {source ? <SourceChip source={source} /> : null}
      {category ? <span className={`${styles.chip} ${styles.category}`}>{category}</span> : null}
    </button>
  );
}

function ControlBar({ prompt, className = '', children }: { prompt: string; className?: string; children: ReactNode }) {
  return (
    <div className={`${styles.controlBar} ${className}`} aria-hidden="true">
      <span className={styles.controlPrompt}>{prompt}</span>
      <Paperclip className={styles.controlIcon} />
      {children}
      <span className={styles.controlSend}>
        <PaperPlaneRight weight="fill" />
      </span>
    </div>
  );
}

/** Section 03: the task screen, with tasks the visitor can check off. A pointer checks two of them first. */
export function TaskWindow() {
  const t = useTranslations('v3.product');
  const cat = (key: Category) => t(`cat.${key}`);
  const schoolRef = useRef<TaskHandle>(null);
  const coffeeRef = useRef<TaskHandle>(null);
  const { windowRef, cursorRef, take } = useTaskDemo([schoolRef, coffeeRef]);

  // The sound only loads for who gets near the first list.
  useEffect(() => {
    if (!windowRef.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        preloadTaskSound();
        observer.disconnect();
      },
      { rootMargin: '50% 0px' },
    );
    observer.observe(windowRef.current);
    return () => observer.disconnect();
  }, [windowRef]);

  return (
    <div ref={windowRef} className={styles.window} role="group" aria-label={t('window')} onClickCapture={take}>
      <div className={styles.sidebar} aria-hidden="true">
        <div className={styles.user}>
          <img src={`${A}/marina.webp`} alt="" width={54} height={54} />
          <span>
            <b>{t('user')}</b>
            <small>{t('plan')}</small>
          </span>
          <SidebarSimple />
        </div>
        <ul className={styles.menu}>
          <li className={styles.menuActive}><Checks />{t('tasks')}</li>
          <li><Note />{t('notes')}</li>
          <li><SquaresFour />{t('apps')}</li>
          <li><MagnifyingGlass />{t('search')}</li>
        </ul>
        <p className={styles.menuLabel}>{t('chats')} <CaretRight weight="fill" /></p>
        <p className={styles.menuLabel}>{t('categories')} <CaretDown weight="fill" /><Plus className={styles.menuPlus} /></p>
        <ul className={styles.menu}>
          {(['home', 'personal', 'health', 'work'] as const).map((key) => (
            <li key={key}><Hash />{cat(key)}</li>
          ))}
        </ul>
        <div className={styles.sidebarFoot}>
          <span className={styles.themeSwitch}><Sun weight="bold" /></span>
          {t('lightMode')}
          <i><Lightbulb /></i>
          <i><Bug /></i>
        </div>
      </div>
      <div className={styles.main}>
        <div className={styles.mainHead} aria-hidden="true">
          <strong>{t('tasks')}</strong>
          <span className={styles.outline}><FunnelSimple />{t('filter')}</span>
          <span className={styles.segmented}>
            <span><Checks />{t('list')}</span>
            <Kanban />
            <CalendarBlank />
          </span>
        </div>
        <div className={styles.lists}>
          <p className={styles.group}>
            <CaretDown /> {t('today')}
            <span className={styles.columnLabel}>{t('source')}</span>
          </p>
          <TaskRow name={t('items.meeting')} when={t('when.meeting')} source="calendar" />
          <TaskRow ref={schoolRef} name={t('items.school')} urgent source="whatsapp" />
          <TaskRow ref={coffeeRef} name={t('items.coffee')} />
          <TaskRow name={t('items.cleaning')} />
          <p className={styles.group}><CaretDown /> {t('tomorrow')}</p>
          <TaskRow name={t('items.dentist')} when={t('when.dentist')} source="calendar" />
          <TaskRow name={t('items.yeast')} when={t('when.yeast')} source="chatgpt" />
          <p className={styles.group}><CaretDown /> {t('restOfWeek')}</p>
          <TaskRow name={t('items.insurance')} when={t('when.insurance')} source="gmail" />
          <TaskRow name={t('items.technician')} when={t('when.technician')} source="whatsapp" />
        </div>
      </div>
      <ControlBar prompt={t('prompt')} className={styles.windowBar}>
        <span className={styles.controlModes}>
          <span><Sparkle weight="fill" /></span>
          <PencilSimple />
        </span>
      </ControlBar>
      <span ref={cursorRef} className={styles.cursor} aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M4.6 2.7 19.7 12c.8.5.5 1.7-.4 1.9l-6.2 1-3.5 5.3c-.5.8-1.7.6-1.9-.3L3.1 3.8c-.2-.9.7-1.6 1.5-1.1Z" />
        </svg>
      </span>
    </div>
  );
}

/** Section 04: the short list the octopus holds. */
export function TaskListCard({ className = '' }: { className?: string }) {
  const t = useTranslations('v3');
  return (
    <div className={`${styles.card} ${className}`}>
      <TaskRow name={t('apps.items.dentist')} when={t('apps.dentistTime')} source="calendar" />
      <TaskRow name={t('apps.items.food')} urgent source="whatsapp" />
      <TaskRow name={t('apps.items.bill')} source="gmail" />
      <TaskRow name={t('apps.items.passport')} source="claude" />
      <TaskRow name={t('apps.items.contract')} source="whatsapp" />
    </div>
  );
}

const NOTE_TABS = [
  { id: 'summary', Icon: SummaryIcon },
  { id: 'notes', Icon: NoteIcon },
  { id: 'transcript', Icon: Subtitles },
] as const;

/** The transcript while the microphone is on: what was said so far. */
function NoteTranscript({ segments, spoken }: { segments: string[][]; spoken: number }) {
  const t = useTranslations('v3.voice');
  let start = 0;
  return (
    <ol className={styles.transcript} aria-hidden="true">
      {segments.map((words, i) => {
        const first = start;
        start += words.length;
        return (
          <li key={i} hidden={spoken <= first}>
            <time>{t('spokenAt')}</time>
            <p>
              {words.map((word, w) => (
                <span key={w} className={first + w < spoken ? styles.said : ''}>{word} </span>
              ))}
            </p>
          </li>
        );
      })}
      <li className={styles.listening}>{t('listening')}</li>
    </ol>
  );
}

/** The shape of the summary while it is written, as in the app. */
const SKELETON = [
  ['22%', '92%', '100%', '64%'],
  ['34%', '84%', '72%', '58%'],
  ['34%', '76%', '48%'],
];

function NoteSkeleton() {
  const t = useTranslations('v3.voice');
  return (
    <div className={styles.skeleton} aria-hidden="true">
      <div className={styles.noteRow}>
        <small>{t('generating')}</small>
      </div>
      {SKELETON.map((widths, i) => (
        <div key={i}>
          {widths.map((width, line) => (
            <i key={line} style={{ width }} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Section 06: a head full of loose ends, talked through and summed up. */
export function NoteCard({ className = '' }: { className?: string }) {
  const t = useTranslations('v3.voice');
  const note = useTranslations('v2.illustrations.note');
  const product = useTranslations('v3.product');
  const segments = [t('said1'), t('said2'), t('said3')].map((text) => text.split(' '));
  const { noteRef, viewsRef, stage, spoken, seconds, skip } = useNoteStory(segments.flat());
  const listening = stage === 'listening';
  const activeTab: (typeof NOTE_TABS)[number]['id'] = listening ? 'transcript' : 'summary';
  const tabLabel = { summary: note('summaryTab'), notes: product('notes'), transcript: t('transcriptTab') };
  const view = (name: NoteStage) => `${styles.noteView} ${stage === name ? styles.noteViewOn : ''}`;

  return (
    <div
      ref={noteRef}
      className={`${styles.note} ${className}`}
      role="group"
      aria-label={t('window')}
      onClickCapture={stage === 'ready' ? undefined : skip}
    >
      <div className={styles.noteTop} aria-hidden="true">
        <i><ArrowLeft /></i>
        <i><Copy /></i>
        <i><DotsThreeVertical weight="bold" /></i>
      </div>
      <strong className={styles.noteTitle}>{t('noteTitle')}</strong>
      <div className={styles.noteTags} aria-hidden="true">
        <span className={styles.noteTabs}>
          {NOTE_TABS.map(({ id, Icon }) => (
            <span key={id} className={id === activeTab ? styles.noteTabOn : ''}>
              <Icon />
              <span><b>{tabLabel[id]}</b></span>
            </span>
          ))}
        </span>
        <span className={styles.tag}><CalendarBlank />{t('noteDate')}<X /></span>
        <span className={styles.tag}><Hash />{product('cat.personal')}<X /></span>
      </div>
      <div ref={viewsRef} className={styles.noteViews}>
        <div className={`${view('listening')} ${styles.noteViewRight}`}>
          <NoteTranscript segments={segments} spoken={spoken} />
        </div>
        <div className={`${view('generating')} ${listening ? styles.noteViewLeft : ''}`}>
          <NoteSkeleton />
        </div>
        <div className={view('ready')} inert={stage !== 'ready'}>
          <div className={styles.noteRow} aria-hidden="true">
            <small>{t('generated')}</small>
            <span className={styles.outline}><ArrowsClockwise />{t('regenerate')}</span>
          </div>
          <b className={styles.noteHeading}>{note('summaryTab')}</b>
          <p>{t('summary')}</p>
          <div className={styles.noteRow}>
            <b className={styles.noteHeading}>{note('nextSteps')}</b>
            <span className={styles.outline} aria-hidden="true"><ListChecks />{t('sync')}</span>
          </div>
          <TaskRow name={t('step1')} when={t('step1When')} category={product('cat.personal')} />
          <TaskRow name={t('step2')} when={t('step2When')} category={product('cat.personal')} />
          <TaskRow name={t('step3')} when={t('step3When')} category={product('cat.personal')} />
        </div>
      </div>
      <ControlBar prompt={t('prompt')} className={`${styles.noteBar} ${listening ? styles.noteBarLive : ''}`}>
        <span className={styles.controlModes}>
          {listening ? (
            <>
              <span className={styles.meter}><i /><i /><i /><i /><i />0:{String(seconds).padStart(2, '0')}</span>
              <span><Stop weight="fill" />{t('stop')}</span>
            </>
          ) : (
            <>
              <Waveform />
              <span><Play weight="fill" />{t('record')}</span>
            </>
          )}
        </span>
      </ControlBar>
    </div>
  );
}
