'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  ArrowClockwise,
  CaretLeft,
  CaretRight,
  FileText,
  ListChecks,
  Microphone,
  Pause,
  Play,
  Sparkle,
} from '@phosphor-icons/react';
import styles from './HomeV2.module.css';
import { Link } from '../../../i18n/navigation';
import { Button } from '../../components/Button/Button';
import { AiChatIllustration } from './AiChatIllustration';
import { AiModeSlideArt } from './AiModeSlideArt';
import { AppsSlideArt } from './AppsSlideArt';
import { ChatSlideArt } from './ChatSlideArt';
import { MemorySlideArt } from './MemorySlideArt';
import { ManageCardArt } from './ManageCardArt';
import { NoteWindow } from './NoteWindow';
import { DeviceArt } from './DeviceArt';
import { ThemeSlideArt } from './ThemeSlideArt';
import { APP_URL } from '../../lib/appLinks';
import { CtaFooter, SiteNav, pageClassName, useAttributedLinks } from './SiteChrome';
import { ProOfferCard, ProOfferLead } from './ProOfferCard';
import type { PlanOffer } from '../../lib/chatgptOffer';
import { APP_STORE_URL } from '../../lib/storeLinks';
import { PRICES, currencyForLocale, formatMoney } from './precos/pricingData';

const A = '/assets/v2';

type Slide = {
  /** Key of `v2.home.slides`. */
  key: 'devices' | 'apps' | 'memory' | 'withOrWithoutAi' | 'chat' | 'theme';
  /** Picture and video of the pt-BR app. The en-US ones are beside them: see `screenFile`. */
  image?: string;
  video?: { webm: string; mp4: string };
  /** Drawn in HTML instead of an image or video. */
  art?: 'apps' | 'memory' | 'aiMode' | 'chat' | 'theme';
  /** Time on screen in ms, when the slide's animation needs more than SLIDE_DURATION. */
  duration?: number;
};

/** A picture or video of the app for a locale: `name.ext` in pt-BR, `name.en-US.ext` in en-US. */
const screenFile = (file: string, locale: string) =>
  locale === 'en-US' ? file.replace(/(\.\w+)$/, '.en-US$1') : file;

const slides: Slide[] = [
  {
    // Figma 406:7029 ("Devices · animação"), exported as a 7 s video.
    key: 'devices',
    image: `${A}/slide-dispositivos.jpg`,
    video: { webm: '/assets/videos/devices-jarvi.webm', mp4: '/assets/videos/devices-jarvi.mp4' },
  },
  // Figma 391:20047, drawn and animated in HTML (AppsSlideArt).
  { key: 'apps', art: 'apps' },
  // The account dialog's Memory page, drawn in HTML (MemorySlideArt). Still.
  { key: 'memory', art: 'memory' },
  // Figma 515:20021, drawn and animated in HTML (AiModeSlideArt). It stays for
  // one full run of its 8.8 s story.
  { key: 'withOrWithoutAi', art: 'aiMode', duration: 8800 },
  // Figma 519:29542, built from layers and animated in HTML (ChatSlideArt): 9.6 s.
  { key: 'chat', art: 'chat', duration: 9600 },
  // Figma 519:27340, six pictures that cross-fade (ThemeSlideArt): 10.2 s.
  { key: 'theme', art: 'theme', duration: 10200 },
];

const SLIDE_DURATION = 6000;
/** Extra time on the first slide, once the carousel is on screen. */
const START_DELAY = 3000;

const assistants = [
  { name: 'ChatGPT', logo: `${A}/logo-chatgpt.svg`, size: 30 },
  { name: 'Claude', logo: `${A}/logo-claude.png`, size: 40, rounded: true },
  { name: 'Grokbot', logo: `${A}/logo-grok.svg`, size: 40 },
  { name: 'Gemini', logo: `${A}/logo-gemini.png`, size: 40 },
];

/** `id` is the key of `v2.home.manage.cards`. */
const manageCards = [
  { id: 'reminders', background: `${A}/card-lembretes-bg.png`, kind: 'lembretes' },
  { id: 'recurrence', background: `${A}/card-recorrencia-bg.png`, kind: 'recorrencia' },
  { id: 'aiEditing', background: `${A}/card-edicao-bg.png`, kind: 'edicao' },
] as const;

/** `id` is the key of `v2.home.notes.features`. */
const noteFeatures = [
  { id: 'record', Icon: Microphone },
  { id: 'transcript', Icon: FileText },
  { id: 'summarize', Icon: Sparkle },
  { id: 'tasks', Icon: ListChecks },
] as const;

const br = () => <br />;

type HomeV2Props = {
  offer?: PlanOffer;
  initialLoginHref?: string;
  initialSignupHref?: string;
};

export default function HomeV2({
  offer,
  initialLoginHref = `${APP_URL}/`,
  initialSignupHref = `${APP_URL}/criar-conta`,
}: HomeV2Props) {
  const { loginHref, signupHref, goAttributed } = useAttributedLinks(
    'home_v2',
    initialLoginHref,
    initialSignupHref,
  );
  const offerPrices = offer?.variant === 'A' ? undefined : offer;
  const t = useTranslations('v2');
  const locale = useLocale();
  // Reais on the pt-BR page, dollars on the en-US one (same on the server).
  const currency = currencyForLocale(locale);
  const prices = PRICES[currency];
  const money = (amount: number) => formatMoney(amount, currency, locale);

  // Without a store link yet, the store button opens the web app sign-up.
  const appStoreHref = APP_STORE_URL || signupHref;

  return (
    <main className={pageClassName}>
      <SiteNav loginHref={loginHref} signupHref={signupHref} goAttributed={goAttributed} />

      {/* Hero */}
      <header className={styles.hero}>
        <div className={styles.heroBg} aria-hidden="true">
          <img src={`${A}/hero.jpg`} alt="" fetchPriority="high" className={styles.heroImage} />
          <div className={styles.heroOverlay} />
          <img src={`${A}/hero-curve.svg`} alt="" className={styles.heroCurve} />
        </div>

        <div className={styles.heroContent}>
          <span className={styles.betaTag}>
            <Sparkle size={16} weight="fill" aria-hidden="true" />
            {t('home.betaTag')}
          </span>
          <div className={styles.heroTitleGroup}>
            <h1 className={styles.heroTitle}>{t.rich('home.heroTitle', { br })}</h1>
            <p className={styles.heroLead}>
              {t.rich('home.heroLead', {
                wideBr: () => <br className={styles.hideOnMobile} />,
              })}
            </p>
          </div>
        </div>

        <div className={styles.appPreview}>
          <img
            src={screenFile(`${A}/app-preview.jpg`, locale)}
            alt={t('home.previewAlt')}
            fetchPriority="high"
            width={1160}
            height={676}
          />
        </div>
      </header>

      <div className={styles.sections}>
        {/* Captura */}
        <section className={styles.capture} aria-labelledby="captura-title">
          <div className={styles.sectionHeader}>
            <span className={`${styles.tag} ${styles.tagSmall}`}>{t('home.capture.tag')}</span>
            <div className={styles.titleGroup}>
              <h2 id="captura-title" className={styles.h2}>
                {t('home.capture.title')}
              </h2>
              <p className={`${styles.leadMuted} ${styles.captureLead}`}>
                {t('home.capture.lead')}
              </p>
            </div>
          </div>
          <Carousel />
        </section>

        {/* Notas */}
        <section className={styles.notes} aria-labelledby="notas-title">
          <NoteWindow className={styles.notesWindow} />
          <div className={styles.notesText}>
            <span className={`${styles.tag} ${styles.tagSmall} ${styles.tagBeige}`}>
              {t('home.notes.tag')}
            </span>
            <div className={styles.titleGroup}>
              <h2 id="notas-title" className={styles.h2Large}>
                {t.rich('home.notes.title', { br })}
              </h2>
              <p className={styles.notesLead}>{t('home.notes.lead')}</p>
            </div>
            <ul className={styles.noteFeatures}>
              {noteFeatures.map(({ id, Icon }) => (
                <li key={id}>
                  <Icon size={28} aria-hidden="true" />
                  {t(`home.notes.features.${id}`)}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Do assistente de IA para a lista */}
        <section className={styles.split} aria-labelledby="assistentes-title">
          <div className={`${styles.splitText} ${styles.splitTextNarrow}`}>
            <div className={styles.titleGroup}>
              <h2 id="assistentes-title" className={styles.h2}>
                {t('home.assistants.title')}
              </h2>
              <p className={styles.leadInk}>{t('home.assistants.lead')}</p>
            </div>
            <ul className={styles.assistants}>
              {assistants.map((assistant) => (
                <li key={assistant.name} className={styles.assistant}>
                  <span className={styles.assistantIcon}>
                    <img
                      src={assistant.logo}
                      alt=""
                      width={assistant.size}
                      height={assistant.size}
                      className={assistant.rounded ? styles.assistantLogoRounded : undefined}
                    />
                  </span>
                  <span className={styles.assistantName}>{assistant.name}</span>
                </li>
              ))}
              <li className={styles.assistant}>
                <span className={`${styles.assistantIcon} ${styles.assistantMore}`} aria-hidden="true">
                  +
                </span>
                <span className={styles.assistantName}>{t('home.assistants.more')}</span>
              </li>
            </ul>
          </div>
          <AiChatIllustration className={styles.aiIllustration} />
        </section>

        {/* Organize */}
        <section className={styles.manage} aria-labelledby="organize-title">
          <div className={styles.sectionHeader}>
            <span className={`${styles.tag} ${styles.tagMedium}`}>{t('home.manage.tag')}</span>
            <div className={styles.titleGroup}>
              <h2 id="organize-title" className={styles.h2Large}>
                {t('home.manage.title')}
              </h2>
              <p className={`${styles.leadInk} ${styles.manageLead}`}>{t('home.manage.lead')}</p>
            </div>
          </div>
          <div className={styles.manageCards}>
            {manageCards.map((card) => (
              <article key={card.id} className={styles.manageCard}>
                <img className={styles.manageCardBg} src={card.background} alt="" loading="lazy" />
                <div className={styles.manageCardText}>
                  <h3 className={styles.h3}>{t(`home.manage.cards.${card.id}.title`)}</h3>
                  <p>{t(`home.manage.cards.${card.id}.description`)}</p>
                </div>
                <ManageCardArt kind={card.kind} />
              </article>
            ))}
          </div>
          <p className={styles.manageMore}>{t('home.manage.more')}</p>
        </section>

        {/* Celular e relógio */}
        <section className={styles.split} aria-labelledby="mobile-title">
          <DeviceArt className={styles.deviceArt} />
          <div className={styles.splitText}>
            <div className={styles.titleGroup}>
              <h2 id="mobile-title" className={styles.h2}>
                {t.rich('home.mobile.title', { br })}
              </h2>
              <p className={styles.leadInk}>{t('home.mobile.lead')}</p>
            </div>
            {!offerPrices && <a href={appStoreHref} className={`${styles.darkButton} ${styles.storeButton}`}>
              <img src={`${A}/icon-apple.svg`} alt="" width={20} height={20} />
              {t('home.mobile.appStore')}
            </a>}
          </div>
        </section>

        {/* Planos */}
        <section id="planos" className={styles.plans} aria-labelledby="planos-title" data-offer={offer?.variant}>
          <div className={styles.sectionHeader}>
            <span className={styles.tag}>{t('home.plans.tag')}</span>
            <div className={styles.titleGroup}>
              <h2 id="planos-title" className={styles.h2}>
                {t(offerPrices ? 'plans.experimentTitle' : 'plans.title')}
              </h2>
              <p className={`${styles.lead} ${styles.plansLead}`}>
                {offerPrices
                  ? <ProOfferLead offer={offerPrices} />
                  : t.rich('home.plans.lead', { br: offer ? () => ' ' : br })}
              </p>
            </div>
          </div>
          {offerPrices ? (
            <ProOfferCard offer={offerPrices} signupHref={signupHref} goAttributed={goAttributed} />
          ) : (
            <div className={styles.planCards}>
              <article className={styles.planCard}>
                <div className={styles.planTop}>
                  <h3 className={styles.planName}>{t('plans.free')}</h3>
                  <p className={styles.planDescription}>{t('home.plans.freeDescription')}</p>
                </div>
                <div className={styles.planBottom}>
                  <span className={styles.planPrice}>
                    <span className={styles.planValue}>{money(0)}</span>
                    <span className={styles.planNote}>{t('pricing.forever')}</span>
                  </span>
                  <Button className={`${styles.poppinsButton} ${styles.planDarkCta}`} href={signupHref} size="lg" onClick={(e) => goAttributed(e, 'plan_free')}>
                    {t('plans.startFree')}
                  </Button>
                </div>
              </article>
              <article className={`${styles.planCard} ${styles.planCardPro}`}>
                <div className={styles.planTop}>
                  <div className={styles.planNameRow}>
                    <h3 className={styles.planName}>{t('plans.pro')}</h3>
                    <span className={styles.planChip}>{t('plans.trialChip')}</span>
                  </div>
                  <p className={styles.planDescription}>
                    {t('home.plans.proDescription', { amount: money(prices.dailyUnder) })}
                  </p>
                </div>
                <div className={styles.planBottom}>
                  {/* The per-month figure is the yearly plan's: say what is charged. */}
                  <span className={styles.planPrice}>
                    <span className={styles.planValueRow}>
                      <span className={styles.planValue}>{money(prices.annualPerMonth)}</span>
                      <span className={styles.planPeriod}>{t('plans.perMonth')}</span>
                    </span>
                    <span className={styles.planNote}>
                      {t('pricing.billedYearly', { amount: money(prices.annual) })}
                    </span>
                  </span>
                  <Button className={styles.poppinsButton} href={signupHref} size="lg" onClick={(e) => goAttributed(e, 'plan_pro')}>
                    {t('plans.tryPro')}
                  </Button>
                </div>
              </article>
            </div>
          )}
          <Link href="/precos" className={styles.plansMore}>
            {t(offerPrices?.official ? 'plans.moreSingle' : 'home.plans.more')}
          </Link>
        </section>
      </div>

      {/* The experiment keeps this call equal in every arm. The only offer says what comes next: a card. */}
      <CtaFooter variant={offerPrices?.official ? offerPrices.variant : undefined} signupHref={signupHref} goAttributed={goAttributed} />
    </main>
  );
}

function Carousel() {
  const t = useTranslations('v2.home');
  const locale = useLocale();
  const [active, setActive] = useState(0);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [ended, setEnded] = useState(false);
  // Half of the carousel has been scrolled into view.
  const [seen, setSeen] = useState(false);
  // The timer may run: `seen`, plus START_DELAY to look at the first slide.
  const [started, setStarted] = useState(false);
  // The mouse is over a slide; the timer waits while it is.
  const [hovered, setHovered] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const progressRef = useRef(0);
  progressRef.current = progress;
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([]);
  // Set when a drag just happened, so the click that ends it is ignored.
  const swiped = useRef(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef(0);
  activeRef.current = active;
  // True while a finger, mouse or trackpad is moving the track.
  const draggingRef = useRef(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setReducedMotion(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  // Nothing moves until the visitor scrolls half of the carousel into view.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let timer = 0;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.5) return;
        observer.disconnect();
        setSeen(true);
        timer = window.setTimeout(() => setStarted(true), START_DELAY);
      },
      { threshold: 0.5 },
    );
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);

  // Fixed timer per slide; stops on the last one and offers a replay.
  useEffect(() => {
    if (!started || paused || hovered || reducedMotion || ended) return;
    let raf = 0;
    let start: number | null = null;
    const duration = slides[active].duration ?? SLIDE_DURATION;
    const tick = (now: number) => {
      if (start === null) start = now - progressRef.current * duration;
      const pct = Math.min((now - start) / duration, 1);
      setProgress(pct);
      if (pct >= 1) {
        // Don't jump away from under a drag; advance once it ends.
        if (draggingRef.current) {
          raf = requestAnimationFrame(tick);
          return;
        }
        if (active >= slides.length - 1) {
          setEnded(true);
          return;
        }
        setActive(active + 1);
        setProgress(0);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, started, paused, hovered, reducedMotion, ended]);

  // Only the active slide's video plays, and only once the carousel is seen.
  // With reduced motion none plays: each one rests on its poster.
  useEffect(() => {
    if (!seen) return;
    videoRefs.current.forEach((video, index) => {
      if (!video) return;
      if (reducedMotion) {
        video.pause();
        // A video that already played goes back to its poster.
        if (video.currentTime > 0) video.load();
      } else if (index === active) {
        video.currentTime = 0;
        void video.play().catch(() => {});
      } else {
        video.pause();
      }
    });
  }, [active, seen, reducedMotion]);

  const goTo = (index: number) => {
    const next = Math.max(0, Math.min(slides.length - 1, index));
    setActive(next);
    setProgress(0);
    setEnded(false);
  };

  // Relative move for the arrows and swipes; reads the latest slide so quick
  // repeated clicks all count.
  const step = (delta: number) => {
    setActive((current) => Math.max(0, Math.min(slides.length - 1, current + delta)));
    setProgress(0);
    setEnded(false);
  };

  const togglePlayback = () => {
    if (ended) {
      goTo(0);
      setPaused(false);
      return;
    }
    setPaused((value) => !value);
  };

  // Swipes: the track follows the finger / trackpad as it moves, then glides
  // to the nearest slide when released (or one slide over on a quick flick).
  // Runs on native listeners and writes the offset straight to the track's
  // style, so dragging doesn't re-render React on every frame.
  useEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return;

    const slideWidth = () =>
      (track.firstElementChild as HTMLElement | null)?.offsetWidth ?? viewport.clientWidth;

    // Rubber band past the first and last slide.
    const resist = (offset: number) => {
      const atStart = activeRef.current === 0 && offset > 0;
      const atEnd = activeRef.current === slides.length - 1 && offset < 0;
      return atStart || atEnd ? offset * 0.3 : offset;
    };

    const follow = (offset: number) => {
      draggingRef.current = true;
      track.style.transition = 'none';
      track.style.setProperty('--drag', `${resist(offset)}px`);
    };

    // Hand the track back to the CSS transition and pick where it lands.
    const release = (offset: number, velocity = 0) => {
      draggingRef.current = false;
      track.style.transition = '';
      track.style.setProperty('--drag', '0px');
      const far = Math.abs(offset) > slideWidth() * 0.18;
      const flick = Math.abs(velocity) > 0.45 && Math.abs(offset) > 12;
      if (far || flick) step(offset < 0 ? 1 : -1);
    };

    // Finger and mouse.
    let pointerId: number | null = null;
    let startX = 0;
    let startY = 0;
    let dragging = false;
    let lastX = 0;
    let lastT = 0;
    let velocity = 0;

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      pointerId = event.pointerId;
      startX = lastX = event.clientX;
      startY = event.clientY;
      lastT = event.timeStamp;
      velocity = 0;
      dragging = false;
      swiped.current = false;
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!dragging) {
        if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
          pointerId = null; // a vertical scroll, not ours
          return;
        }
        if (Math.abs(dx) < 6) return;
        dragging = true;
        swiped.current = true;
        try {
          viewport.setPointerCapture(event.pointerId);
        } catch {
          // The pointer is already gone; the drag still works without capture.
        }
      }
      const dt = event.timeStamp - lastT;
      if (dt > 0) velocity = (event.clientX - lastX) / dt;
      lastX = event.clientX;
      lastT = event.timeStamp;
      follow(dx);
    };

    const onPointerEnd = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      pointerId = null;
      if (!dragging) return;
      dragging = false;
      // A pause before letting go cancels the flick.
      const v = event.timeStamp - lastT > 80 ? 0 : velocity;
      release(event.clientX - startX, v);
    };

    // Trackpad: two-finger horizontal swipes arrive as wheel events, followed
    // by momentum. The track follows them; once it moves a slide, the rest of
    // that gesture is ignored.
    let wheelOffset = 0;
    let wheelLocked = false;
    let quietTimer = 0;

    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      // Keep the browser from treating it as back/forward navigation.
      event.preventDefault();
      window.clearTimeout(quietTimer);
      quietTimer = window.setTimeout(() => {
        if (!wheelLocked && wheelOffset !== 0) release(wheelOffset);
        wheelOffset = 0;
        wheelLocked = false;
      }, 140);
      if (wheelLocked) return;
      wheelOffset -= event.deltaX;
      if (Math.abs(wheelOffset) > slideWidth() * 0.3) {
        release(wheelOffset);
        wheelLocked = true;
        wheelOffset = 0;
        return;
      }
      follow(wheelOffset);
    };

    viewport.addEventListener('pointerdown', onPointerDown);
    viewport.addEventListener('pointermove', onPointerMove);
    viewport.addEventListener('pointerup', onPointerEnd);
    viewport.addEventListener('pointercancel', onPointerEnd);
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('pointermove', onPointerMove);
      viewport.removeEventListener('pointerup', onPointerEnd);
      viewport.removeEventListener('pointercancel', onPointerEnd);
      viewport.removeEventListener('wheel', onWheel);
      window.clearTimeout(quietTimer);
    };
    // `step` only uses state setters and the rest is refs, so bind once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const slide = slides[active];
  const PlaybackIcon = ended ? ArrowClockwise : paused ? Play : Pause;
  const playbackLabel = t(
    ended ? 'carousel.replay' : paused ? 'carousel.resume' : 'carousel.pause',
  );

  return (
    <div
      className={styles.carousel}
      aria-roledescription={t('carousel.roleDescription')}
      aria-label={t('carousel.ariaLabel')}
    >
      <div ref={viewportRef} className={styles.carouselViewport}>
        <div
          ref={trackRef}
          className={styles.carouselTrack}
          style={{ ['--active' as string]: active }}
        >
          {slides.map((item, index) => (
            <div
              key={item.key}
              className={`${styles.slide} ${index === active ? styles.slideActive : ''}`}
              role="group"
              aria-roledescription={t('carousel.slideRoleDescription')}
              aria-label={t('carousel.slideLabel', {
                index: index + 1,
                total: slides.length,
                title: t(`slides.${item.key}.title`),
              })}
              aria-hidden={index !== active}
              onPointerEnter={(event) => {
                if (event.pointerType === 'mouse') setHovered(true);
              }}
              onPointerLeave={() => setHovered(false)}
              onClick={
                index !== active
                  ? () => {
                      if (!swiped.current) goTo(index);
                    }
                  : undefined
              }
            >
              {item.art === 'apps' ? (
                <AppsSlideArt playing={seen && index === active} />
              ) : item.art === 'memory' ? (
                <MemorySlideArt />
              ) : item.art === 'aiMode' ? (
                <AiModeSlideArt playing={seen && index === active} />
              ) : item.art === 'chat' ? (
                <ChatSlideArt playing={seen && index === active} />
              ) : item.art === 'theme' ? (
                <ThemeSlideArt
                  playing={seen && index === active}
                  near={seen && Math.abs(index - active) <= 1}
                />
              ) : item.video ? (
                <video
                  ref={(el) => {
                    videoRefs.current[index] = el;
                  }}
                  muted
                  playsInline
                  loop
                  preload="none"
                  poster={item.image ? screenFile(item.image, locale) : undefined}
                >
                  <source src={screenFile(item.video.webm, locale)} type="video/webm" />
                  <source src={screenFile(item.video.mp4, locale)} type="video/mp4" />
                </video>
              ) : (
                <img
                  src={item.image ? screenFile(item.image, locale) : undefined}
                  alt=""
                  draggable={false}
                />
              )}
            </div>
          ))}
        </div>
      </div>

      <div className={styles.carouselControls}>
        <div className={styles.carouselDots}>
          {slides.map((item, index) => (
            <button
              key={item.key}
              type="button"
              className={`${styles.dot} ${index === active ? styles.dotActive : ''}`}
              aria-label={t('carousel.goTo', { title: t(`slides.${item.key}.title`) })}
              aria-current={index === active}
              onClick={() => goTo(index)}
            >
              {index === active ? (
                <span
                  className={styles.dotFill}
                  style={{ width: `${(reducedMotion ? 1 : progress) * 100}%` }}
                />
              ) : null}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={styles.playback}
          onClick={togglePlayback}
          aria-label={playbackLabel}
        >
          <PlaybackIcon size={16} weight="fill" aria-hidden="true" />
        </button>
        <div className={styles.carouselArrows}>
          <button
            type="button"
            className={styles.playback}
            onClick={() => step(-1)}
            disabled={active === 0}
            aria-label={t('carousel.previous')}
          >
            <CaretLeft size={18} weight="bold" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.playback}
            onClick={() => step(1)}
            disabled={active === slides.length - 1}
            aria-label={t('carousel.next')}
          >
            <CaretRight size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className={styles.slideText} aria-live="polite">
        <h3 className={styles.slideTitle}>{t(`slides.${slide.key}.title`)}</h3>
        <p className={styles.slideDescription}>{t(`slides.${slide.key}.description`)}</p>
      </div>
    </div>
  );
}
