'use client';

import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { DM_Mono, Kalam, Poppins } from 'next/font/google';
import { useLocale, useTranslations } from 'next-intl';
import {
  Bone,
  Cake,
  CalendarBlank,
  CaretLeft,
  CaretRight,
  ChatText,
  EnvelopeSimple,
  FileText,
  Heartbeat,
  Laptop,
  PaperPlaneRight,
  Plug,
  Plus,
  Receipt,
  ShoppingCart,
  Suitcase,
  type Icon,
} from '@phosphor-icons/react';

import styles from './HomeV3.module.css';
import type { Locale } from '../../../i18n/locale';
import { getPathname } from '../../../i18n/navigation';
import { SiteFooter } from '../../components/SiteFooter/SiteFooter';
import { SiteNav } from '../../components/SiteNav/SiteNav';
import { withPlan } from '../../lib/appLinks';
import { linkClicks } from '../../lib/linkClicks';
import type { OfferPrices } from '../../lib/chatgptOffer';
import { LocaleToggle, useAttributedLinks, type CtaLocation } from '../(site)/SiteChrome';
import { PRICES, currencyForLocale, formatMoney, type Billing } from '../(site)/precos/pricingData';
import { AgentChat } from './AgentChat';
import { PhoneArt } from './PhoneArt';
import { NoteCard, TaskListCard, TaskWindow } from './ProductArt';

/* The home page with the card offer: one sky that goes through a whole day, from
   the open head (01) to the footer. Copy and order come from Figma ("Jarvi ·
   Criativos", page "Explorações", section "Site Jarvi · Página completa ·
   colorida"); 01 and 02 from "01 e 02 · Cena contínua". */

const poppins = Poppins({ subsets: ['latin'], weight: ['500', '600'], variable: '--font-poppins' });
const kalam = Kalam({ subsets: ['latin'], weight: '400', variable: '--font-hand' });
const dmMono = DM_Mono({ subsets: ['latin'], weight: '500', variable: '--font-mono' });

const A = '/assets/v3';

type Vars = CSSProperties & Record<`--${string}`, string | number>;

/** A post-it of the scene: centre, width and clockwise turn, in Figma units. */
type NoteSpec = { img: string; x: number; y: number; w: number; r: number };

const INSIDE_NOTES: NoteSpec[] = [
  { img: 'd1', x: 710, y: 563, w: 107, r: 0 },
  { img: 'd2', x: 659, y: 591, w: 90, r: 0 },
  { img: 'd3', x: 790, y: 586, w: 90, r: 0 },
];

const FLYING_NOTES: NoteSpec[] = [
  { img: 'n5', x: 742, y: 468, w: 58, r: -14 },
  { img: 'n8', x: 838, y: 500, w: 66, r: 6 },
  { img: 'n2', x: 905, y: 436, w: 84, r: -8 },
  { img: 'n6', x: 1002, y: 478, w: 92, r: -10 },
  { img: 'n3', x: 1102, y: 405, w: 116, r: 6 },
  { img: 'n7', x: 1221, y: 440, w: 116, r: 8 },
  { img: 'n8', x: 1376, y: 352, w: 172, r: -4 },
];

/** Behind the cloud band: one note going in, one coming out below. */
const CLOUD_NOTES: NoteSpec[] = [
  { img: 'n7', x: 1108, y: 818, w: 108, r: 14 },
  { img: 'n6', x: 1246, y: 1230, w: 112, r: -8 },
];

const FALLING_NOTES: NoteSpec[] = [
  { img: 'n5', x: 1300, y: 560, w: 86, r: -10 },
  { img: 'n8', x: 1168, y: 596, w: 64, r: 6 },
];

function PostIt({ note, index = 0, className = '' }: { note: NoteSpec; index?: number; className?: string }) {
  return (
    <span
      className={`${styles.postIt} ${className}`}
      style={{ '--x': note.x, '--y': note.y, '--w': note.w, '--r': `${note.r}deg`, '--i': index } as Vars}
    >
      <img src={`${A}/post-it-${note.img}.webp`} alt="" />
    </span>
  );
}

type PerspectiveName = 'hero' | 'problema' | 'produto' | 'agentes' | 'casos' | 'preco';

/** Title drawn in perspective (outlines), one file per language and width. */
function PerspectiveTitle({ as: Tag = 'h2', name, text, id }: { as?: 'h1' | 'h2'; name: PerspectiveName; text: string; id: string }) {
  const locale = useLocale() as Locale;
  return (
    <Tag id={id} className={styles.perspective}>
      <span className={styles.srOnly}>{text}</span>
      <picture>
        <source media="(max-width: 820px)" srcSet={`${A}/titulos/${name}-celular.${locale}.svg`} />
        <img src={`${A}/titulos/${name}.${locale}.svg`} alt="" />
      </picture>
    </Tag>
  );
}

/** Band of clouds over the line where one sky gives way to the next. */
function Seam({ img, flip = false }: { img: 'faixa-de-nuvens' | 'faixa-noite' | 'faixa-aurora'; flip?: boolean }) {
  return <img src={`${A}/${img}.webp`} alt="" className={`${styles.seam} ${flip ? styles.seamFlip : ''}`} loading="lazy" />;
}

function Cloud({ className }: { className: string }) {
  return <img src={`${A}/nuvem.webp`} alt="" className={`${styles.cloud} ${className}`} loading="lazy" />;
}

const EXAMPLES = ['grandma', 'bill', 'gift', 'dentist'] as const;

/** Types and erases the example phrases while the field is idle. */
function useTypedExample(phrases: string[], idle: boolean) {
  const [typed, setTyped] = useState(phrases[0]);
  const state = useRef({ phrase: 0, length: phrases[0].length, erasing: true });
  const key = phrases.join('|');

  useEffect(() => {
    if (!idle || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const list = key.split('|');
    let timer: number;
    const step = () => {
      const s = state.current;
      s.length += s.erasing ? -1 : 1;
      let wait = s.erasing ? 22 : 58;
      if (s.erasing && s.length <= 0) {
        s.erasing = false;
        s.phrase = (s.phrase + 1) % list.length;
        wait = 320;
      } else if (!s.erasing && s.length >= list[s.phrase].length) {
        s.erasing = true;
        wait = 2600;
      }
      setTyped(list[s.phrase].slice(0, Math.max(0, s.length)));
      timer = window.setTimeout(step, wait);
    };
    timer = window.setTimeout(step, 2600);
    return () => window.clearTimeout(timer);
  }, [idle, key]);

  return typed;
}

type Links = ReturnType<typeof useAttributedLinks>;

function Cta({ links, location, plan, className = '' }: { links: Links; location: CtaLocation; plan?: Billing; className?: string }) {
  const t = useTranslations('v3');
  return (
    <a href={plan ? withPlan(links.signupHref, plan) : links.signupHref} className={`${styles.button} ${className}`} {...linkClicks((e) => links.goAttributed(e, location))}>
      {t('cta')}
    </a>
  );
}

/** The site's menu, loose on the sky at the top of the page; a glass pill once it scrolls. */
function Nav({ links }: { links: Links }) {
  const t = useTranslations('v3');
  const top = useRef<HTMLSpanElement>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    if (!top.current) return;
    const observer = new IntersectionObserver(([entry]) => setStuck(!entry.isIntersecting));
    observer.observe(top.current);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <span ref={top} className={styles.navTop} aria-hidden="true" />
      <SiteNav
        classes={{
          navBar: `${styles.nav} ${stuck ? styles.navStuck : ''}`,
          brandRow: styles.brand,
          navActions: styles.navActions,
          link: styles.navLink,
          signup: `${styles.button} ${styles.navButton}`,
          wide: styles.navWide,
          menu: styles.navMenu,
          login: styles.navLogin,
          menuLogin: styles.navMenuLogin,
        }}
        labels={{ login: t('nav.login'), signup: t('cta') }}
        language={<LocaleToggle className={styles.navLocale} />}
        loginHref={links.loginHref}
        signupHref={links.signupHref}
        pricingHref="#v3-pricing"
        onLoginClick={(event) => links.goAttributed(event, 'login')}
        onSignupClick={(event) => links.goAttributed(event, 'navbar')}
        brandLinksHome
      />
    </>
  );
}

/** Sections 01 and 02: one sky, joined by a band of clouds. */
function Scene({ links, onThrow }: { links: Links; onThrow: (note: string) => void }) {
  const t = useTranslations('v3');
  const [value, setValue] = useState('');
  const [focused, setFocused] = useState(false);
  const [thrown, setThrown] = useState<{ id: number; text: string }[]>([]);
  const phrases = EXAMPLES.map((key) => t(`hero.examples.${key}`));
  const typed = useTypedExample(phrases, !focused && value === '');
  const field = useRef<HTMLInputElement>(null);

  // What was written leaves the head as a post-it.
  const throwNote = (event: FormEvent) => {
    event.preventDefault();
    const text = value.trim();
    // The examples are not the person's: an empty field asks for a task.
    if (!text) {
      field.current?.focus();
      return;
    }
    setThrown((notes) => [...notes.slice(-3), { id: Date.now(), text }]);
    onThrow(text);
    setValue('');
  };

  return (
    <div className={styles.scene}>
      <section className={styles.hero} aria-labelledby="v3-hero-title">
        <PerspectiveTitle as="h1" id="v3-hero-title" name="hero" text={t('hero.title')} />
        <form className={styles.field} onSubmit={throwNote}>
          <label className={styles.srOnly} htmlFor="v3-field">
            {t('hero.fieldLabel')}
          </label>
          <input
            ref={field}
            id="v3-field"
            value={value}
            maxLength={70}
            autoComplete="off"
            onChange={(e) => setValue(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
          />
          {value === '' && !focused ? (
            <span className={styles.typed} aria-hidden="true">
              {typed}
            </span>
          ) : null}
          <button type="submit" aria-label={t('hero.send')}>
            <PaperPlaneRight weight="fill" />
          </button>
        </form>
        <p className={styles.guarantee} aria-live="polite">
          {thrown.length ? (
            <>
              {t('hero.thrown')}{' '}
              <a href={links.signupHref} {...linkClicks((e) => links.goAttributed(e, 'hero'))}>
                {t('hero.thrownCta')}
              </a>
            </>
          ) : (
            t('hero.guarantee')
          )}
        </p>
        <div className={`${styles.art} ${styles.heroArt}`} aria-hidden="true">
          <div className={styles.statue}>
            <img src={`${A}/estatua.webp`} alt="" className={styles.statueImage} fetchPriority="high" />
            {INSIDE_NOTES.map((note) => (
              <PostIt key={note.img} note={note} className={styles.inside} />
            ))}
            {thrown.map((note) => (
              // Session replays leave out what the person wrote.
              <span key={note.id} className={`${styles.thrown} ph-no-capture`}>
                <span>{note.text}</span>
              </span>
            ))}
            <img src={`${A}/estatua-borda.webp`} alt="" className={styles.statueImage} />
          </div>
          <div className={styles.flight}>
            {FLYING_NOTES.map((note, i) => (
              <PostIt key={i} note={note} index={i} className={styles.flying} />
            ))}
          </div>
          {CLOUD_NOTES.map((note, i) => (
            <PostIt key={i} note={note} index={i} className={styles.falling} />
          ))}
          <img src={`${A}/faixa-de-nuvens.webp`} alt="" className={styles.cloudBand} />
        </div>
      </section>
      <section className={styles.problem} aria-labelledby="v3-problem-title">
        <PerspectiveTitle id="v3-problem-title" name="problema" text={t('problem.title')} />
        <div className={`${styles.art} ${styles.brainArt}`} aria-hidden="true">
          <img src={`${A}/cerebro.webp`} alt="" className={styles.brain} />
          <img src={`${A}/mar-de-nuvens.webp`} alt="" className={styles.cloudSea} />
          {FALLING_NOTES.map((note, i) => (
            <PostIt key={i} note={note} index={i} className={styles.falling} />
          ))}
        </div>
      </section>
    </div>
  );
}

function Product() {
  const t = useTranslations('v3.product');
  return (
    <section className={styles.product} aria-labelledby="v3-product-title">
      <Seam img="faixa-de-nuvens" flip />
      <div className={styles.inner}>
        <PerspectiveTitle id="v3-product-title" name="produto" text={t('title')} />
        <p className={styles.lead}>{t('text')}</p>
        <TaskWindow />
      </div>
      <Cloud className={styles.productCloudRight} />
      <Cloud className={styles.productCloudLeft} />
    </section>
  );
}

const APPS = [
  { key: 'whatsapp', logo: 'logo-whatsapp.svg' },
  { key: 'calendar', logo: 'logo-google-agenda.webp' },
  { key: 'chatgpt', logo: 'logo-chatgpt.svg' },
  { key: 'claude', logo: 'logo-claude.svg' },
] as const;

function Apps() {
  const t = useTranslations('v3.apps');
  return (
    <section className={styles.apps} aria-labelledby="v3-apps-title">
      <div className={styles.sheet} />
      <div className={styles.inner}>
        <h2 id="v3-apps-title">{t('title')}</h2>
        <p className={styles.lead}>{t('text')}</p>
        <div className={`${styles.art} ${styles.appsArt}`} role="group" aria-label={t('art')}>
          <img src={`${A}/polvo.webp`} alt="" className={styles.octopus} loading="lazy" />
          {APPS.map(({ key, logo }) => (
            <span key={key} className={`${styles.appTile} ${styles[key]}`}>
              <img src={`${A}/${logo}`} alt="" loading="lazy" />
            </span>
          ))}
          <img src={`${A}/polvo-bracos.webp`} alt="" className={`${styles.octopus} ${styles.octopusArms}`} loading="lazy" />
          <TaskListCard className={styles.appsList} />
        </div>
        <p className={styles.moreApps}>{t('more')}</p>
      </div>
    </section>
  );
}

function Devices() {
  const t = useTranslations('v3.devices');
  // The watch screen is the one of the current site, with its words.
  const tw = useTranslations('v2.illustrations.devices');
  return (
    <section className={styles.devices} aria-labelledby="v3-devices-title">
      <Seam img="faixa-noite" />
      <div className={`${styles.art} ${styles.owlArt}`} aria-hidden="true" inert>
        <div className={styles.owl}>
          <img src={`${A}/coruja.webp`} alt="" loading="lazy" />
          <span className={styles.owlNote}>{t('note')}</span>
        </div>
        <PhoneArt className={styles.phone} time="3:07" />
      </div>
      <div className={styles.inner}>
        <h2 id="v3-devices-title">{t('title')}</h2>
        <p className={styles.lead}>{t('text')}</p>
        <p className={styles.where}>{t('where')}</p>
        <div className={styles.watch} aria-hidden="true">
          <img src={`${A}/relogio.webp`} alt="" loading="lazy" />
          <div className={styles.watchFace}>
            <div className={styles.watchBar}>
              Jarvi <small>3:07</small>
            </div>
            <i>
              <img src="/assets/v2/jarvi-mark.svg" alt="" loading="lazy" />
            </i>
            <p>{tw('voiceLabel')}</p>
            <div className={styles.watchChips}>
              <span>
                {tw('watchToday')} <small>3</small>
              </span>
              <span>
                {tw('watchUpcoming')} <small>5</small>
              </span>
            </div>
          </div>
        </div>
        <div className={styles.owlTask}>
          <i aria-hidden="true">
            <ChatText weight="fill" />
          </i>
          <span>
            <b>{t('task')}</b>
            <small>{t('taskTime')}</small>
          </span>
        </div>
      </div>
    </section>
  );
}

/** Heights of the recording's bars, 0 to 1: they grow out of the patient's mouth and fade before the psychologist. */
const SPEECH = Array.from({ length: 52 }, (_, i) => {
  const voice = 0.16 + 0.84 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.43 + 0.6));
  return 0.1 + voice * Math.sin(((i + 1) / 53) * Math.PI) ** 0.7;
});

/** `side`: on computers, the scene and the note share a row instead of piling up. */
function Voice({ side = false }: { side?: boolean }) {
  const t = useTranslations('v3.voice');
  return (
    <section className={`${styles.voice} ${side ? styles.voiceSide : ''}`} aria-labelledby="v3-voice-title">
      <Seam img="faixa-aurora" flip />
      <div className={styles.inner}>
        <h2 id="v3-voice-title">{t('title')}</h2>
        <p className={styles.lead}>{t('text')}</p>
        <div className={styles.couple} aria-hidden="true">
          <img src={`${A}/paciente.webp`} alt="" className={styles.patient} loading="lazy" />
          <img src={`${A}/psicologa.webp`} alt="" className={styles.psychologist} loading="lazy" />
          <Cloud className={styles.coupleCloudLeft} />
          <Cloud className={styles.coupleCloudRight} />
          {side && <Cloud className={styles.coupleCloudMiddle} />}
        </div>
        <div className={styles.wave} aria-hidden="true">
          {SPEECH.map((height, i) => (
            <i key={i} style={{ '--h': height.toFixed(2), '--i': i } as Vars} />
          ))}
          <span>6:42</span>
        </div>
        <NoteCard className={styles.noteCard} />
      </div>
    </section>
  );
}

/** Some of the tools of Jarvi's MCP server, as they are called there. */
const AGENT_TOOLS = ['create_task', 'list_tasks', 'update_task', 'complete_task', 'list_categories'];

function Agents() {
  const t = useTranslations('v3.agents');
  return (
    <section className={styles.agents} aria-labelledby="v3-agents-title">
      <Seam img="faixa-de-nuvens" flip />
      <div className={styles.inner}>
        <PerspectiveTitle id="v3-agents-title" name="agentes" text={t('title')} />
        <p className={styles.lead}>{t('text')}</p>
        <div className={`${styles.art} ${styles.handsArt}`} aria-hidden="true">
          <img src={`${A}/maos.webp`} alt="" loading="lazy" />
          <span className={styles.handsNote}>{t('note')}</span>
        </div>
        <AgentChat className={styles.agentChat} />
        <p className={styles.agentOpen}>{t('open')}</p>
        <div className={styles.agentTools}>
          <p>{t('tools')}</p>
          <ul>
            {AGENT_TOOLS.map((tool) => (
              <li key={tool}>{tool}</li>
            ))}
          </ul>
        </div>
      </div>
      <Seam img="faixa-de-nuvens" />
    </section>
  );
}

const CASES = [
  { key: 'elephant', img: 'elefante', icon: Heartbeat, light: false },
  { key: 'dog', img: 'cachorro', icon: Bone, light: true },
  { key: 'snail', img: 'caracol', icon: EnvelopeSimple, light: false },
  { key: 'cake', img: 'bolo', icon: Cake, light: true },
  { key: 'ostrich', img: 'avestruz', icon: Receipt, light: false },
  { key: 'fish', img: 'peixe', icon: Cake, light: false },
  { key: 'hamster', img: 'hamster', icon: FileText, light: false },
  { key: 'cow', img: 'vaca', icon: ShoppingCart, light: false },
  { key: 'cat', img: 'gato', icon: Laptop, light: false },
  { key: 'capybara', img: 'capivara', icon: Plug, light: false },
  { key: 'brain', img: 'cerebro', icon: Suitcase, light: false },
  { key: 'skeleton', img: 'esqueleto', icon: FileText, light: true },
] as const satisfies readonly { key: string; img: string; icon: Icon; light: boolean }[];

/** Short titles are printed bigger, so none reaches the animal below. */
function PosterTitle({ text }: { text: string }) {
  const size = text.length <= 12 ? 62 : text.length <= 24 ? 46 : 39.5;
  return <h3 style={{ '--t': size } as Vars}>{text}</h3>;
}

function Cases({ links }: { links: Links }) {
  const t = useTranslations('v3.cases');
  const listRef = useRef<HTMLUListElement>(null);
  const [edge, setEdge] = useState<'start' | 'end' | 'middle'>('start');

  const move = (direction: 1 | -1) => {
    const list = listRef.current;
    const card = list?.querySelector('li');
    if (!list || !card) return;
    const step = card.getBoundingClientRect().width + parseFloat(getComputedStyle(list).columnGap || '0');
    const visible = Math.max(1, Math.floor(list.clientWidth / step) - 1);
    list.scrollBy({ left: direction * step * visible, behavior: 'smooth' });
  };

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    const end = list.scrollLeft + list.clientWidth >= list.scrollWidth - 4;
    setEdge(list.scrollLeft < 4 ? 'start' : end ? 'end' : 'middle');
  };

  return (
    <section className={styles.cases} aria-labelledby="v3-cases-title">
      <div className={`${styles.inner} ${styles.casesHead}`}>
        <PerspectiveTitle id="v3-cases-title" name="casos" text={t('title')} />
        <div className={styles.casesPick}>
          <p className={styles.lead}>{t('pick')}</p>
          <div>
            <Cta links={links} location="cta_section" className={styles.buttonWhite} />
            <button type="button" aria-label={t('previous')} disabled={edge === 'start'} onClick={() => move(-1)}>
              <CaretLeft weight="bold" />
            </button>
            <button type="button" aria-label={t('next')} disabled={edge === 'end'} onClick={() => move(1)}>
              <CaretRight weight="bold" />
            </button>
          </div>
        </div>
      </div>
      <ul ref={listRef} className={styles.posters} onScroll={onScroll} tabIndex={0} aria-label={t('listLabel')}>
        {CASES.map(({ key, img, icon: TaskIcon, light }) => (
          <li key={key} className={light ? styles.posterLight : undefined}>
            <img src={`${A}/cartazes/${img}.webp`} alt="" loading="lazy" />
            <PosterTitle text={t(`${key}.title`)} />
            <div>
              <i aria-hidden="true">
                <TaskIcon weight="fill" />
              </i>
              <span>
                <b>{t(`${key}.task`)}</b>
                <small>
                  <CalendarBlank aria-hidden="true" /> {t(`${key}.when`)}
                </small>
              </span>
            </div>
            <a
              href={links.signupHref}
              aria-label={t('start', { task: t(`${key}.task`) })}
              // Without the word joiners that keep the poster's text on one line.
              {...linkClicks((e) => links.goAttributed(e, 'cta_section', [t(`${key}.task`).replace(/\u2060/g, '')]))}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Prices come from the API (Stripe), so they match the checkout; without an answer, from the published table. */
function Pricing({ links, offer }: { links: Links; offer?: OfferPrices }) {
  const t = useTranslations('v3.pricing');
  const tPlans = useTranslations('v2.plans');
  const locale = useLocale() as Locale;
  const [billing, setBilling] = useState<Billing>('annual');
  const currency = offer?.currency ?? currencyForLocale(locale);
  const money = (amount: number) => formatMoney(amount, currency, locale);
  const monthlyPrice = offer ? offer.monthly / 100 : PRICES[currency].monthly;
  const annualPrice = offer ? offer.annual / 100 : PRICES[currency].annual;
  const discount = Math.round((1 - annualPrice / (monthlyPrice * 12)) * 100) + '%';
  const monthly = money(monthlyPrice);
  // The receipt always compares with this one, the lowest, and says which plan it is.
  const annualPerMonth = money(Math.round((annualPrice * 100) / 12) / 100);
  const lines = [1, 2, 3, 4, 5] as const;

  return (
    <section id="v3-pricing" className={styles.pricing} aria-labelledby="v3-pricing-title">
      <Seam img="faixa-de-nuvens" />
      <div className={styles.sheet} />
      <div className={styles.inner}>
        <PerspectiveTitle id="v3-pricing-title" name="preco" text={t('title')} />
        <div className={styles.offer}>
          <div className={styles.billing} role="group" aria-label={t('billingLabel')}>
            {(['annual', 'monthly'] as const).map((option) => (
              <button key={option} type="button" aria-pressed={billing === option} onClick={() => setBilling(option)}>
                {option === 'monthly' ? t('monthly') : t('annual', { discount })}
              </button>
            ))}
          </div>
          <div aria-live="polite">
            <p className={styles.price}>
              <strong>{billing === 'annual' ? annualPerMonth : monthly}</strong> <span>{t('perMonth')}</span>
            </p>
            <p className={styles.billed}>
              {billing === 'annual'
                ? t('billedAnnual', { total: money(annualPrice), monthly })
                : t('billedMonthly', { annual: annualPerMonth })}
            </p>
          </div>
          <Cta links={links} location="plan_pro" plan={billing} />
          <p className={styles.card}>{t('card')}</p>
          <p className={styles.stripe}>
            {t('stripe')}
            {'\u00a0'}
            <img src={`${A}/logo-stripe.svg`} alt="Stripe" width={60} height={25} />
          </p>
          <ul>
            {(['f1', 'f2', 'f3', 'f4', 'f5'] as const).map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
          <a className={styles.allOfPro} href={`${getPathname({ locale, href: '/precos' })}?plan=${billing}`}>
            {tPlans('moreSingle')}
          </a>
        </div>
        <div className={styles.receipt} aria-hidden="true">
          <div>
            <b>{t('receipt.name')}</b>
            <dl>
              {lines.map((n) => (
                <div key={n}>
                  <dt>{t(`receipt.l${n}`)}</dt>
                  <dd>{t(`receipt.v${n}`)}</dd>
                </div>
              ))}
            </dl>
            <p className={styles.receiptTotal}>
              <span>{t('receipt.total')}</span>
              <span>{t('receipt.totalValue')}</span>
            </p>
            <p className={styles.receiptJarvi}>
              <span>{t('receipt.jarvi')}</span>
              <span>{t('receipt.jarviValue', { price: annualPerMonth })}</span>
            </p>
            <small className={styles.receiptPlan}>{t('receipt.jarviPlan')}</small>
            <i className={styles.barcode} />
            <small>jarvi.life</small>
          </div>
        </div>
      </div>
      <Cloud className={styles.pricingCloud} />
    </section>
  );
}

function Faq() {
  const t = useTranslations('v3.faq');
  return (
    <section className={styles.faq} aria-labelledby="v3-faq-title">
      <div className={styles.inner}>
        <h2 id="v3-faq-title">{t('title')}</h2>
        <img src={`${A}/peixe.webp`} alt="" className={styles.fish} loading="lazy" />
        <div className={styles.questions}>
          {(['card', 'cancel', 'noAi', 'devices'] as const).map((key, i) => (
            <details key={key} open={i === 0}>
              <summary>
                {t(`${key}.q`)}
                <Plus aria-hidden="true" />
              </summary>
              <p>{t(`${key}.a`)}</p>
            </details>
          ))}
        </div>
      </div>
      <div className={styles.end}>
        <Seam img="faixa-de-nuvens" flip />
        <SiteFooter
          classes={{ footer: styles.footer, container: styles.footerInner, links: styles.footerLinks, legal: styles.footerLegal }}
        />
      </div>
    </section>
  );
}

type HomeV3Props = {
  initialLoginHref: string;
  initialSignupHref: string;
  offer?: OfferPrices;
  /** Trial layout of section 06, to compare: `?voz=lado`. */
  voiceSide?: boolean;
};

export default function HomeV3({ initialLoginHref, initialSignupHref, offer, voiceSide }: HomeV3Props) {
  const attributed = useAttributedLinks('home_v3', initialLoginHref, initialSignupHref);
  // What was written goes to the sign-up with any link of the page, so it is not
  // lost. A poster adds its own task.
  const thrown = useRef<string[]>([]);
  const links: Links = {
    ...attributed,
    goAttributed: (event, location, tasks = []) => {
      attributed.goAttributed(event, location, location === 'login' ? [] : [...thrown.current, ...tasks]);
    },
  };
  return (
    <main className={`${styles.page} ${poppins.variable} ${kalam.variable} ${dmMono.variable}`}>
      <Nav links={links} />
      <Scene
        links={links}
        onThrow={(note) => {
          thrown.current = [...thrown.current, note].slice(-10);
        }}
      />
      <Product />
      <Apps />
      <Devices />
      <Voice side={voiceSide} />
      <Agents />
      <Cases links={links} />
      <Pricing links={links} offer={offer} />
      <Faq />
    </main>
  );
}
