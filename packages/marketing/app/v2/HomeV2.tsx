'use client';

import { useEffect, useRef, useState } from 'react';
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
import { Button } from '../components/Button/Button';
import { AiChatIllustration } from './AiChatIllustration';
import { ManageCardArt } from './ManageCardArt';
import { NoteWindow } from './NoteWindow';
import { DeviceArt } from './DeviceArt';
import { APP_URL } from '../lib/appLinks';
import { CtaFooter, PRICING_PATH, SiteNav, pageClassName, useAttributedLinks } from './SiteChrome';
import { APP_STORE_URL, PLAY_STORE_URL } from '../lib/storeLinks';
import { PRICES, detectCurrency, type Currency } from './precos/pricingData';

const A = '/assets/v2';

type Slide = {
  key: string;
  title: string;
  description: string;
  image: string;
  video?: { webm: string; mp4: string };
};

const slides: Slide[] = [
  {
    key: 'whatsapp',
    title: 'Capture tarefas de qualquer jeito, onde estiver',
    description:
      'Envie textos, áudios ou documentos e a Jarvi entende o contexto e cria as tarefas para você.',
    image: `${A}/slide-whatsapp.png`,
  },
  {
    key: 'apps',
    title: 'Tudo o que chega vira tarefa',
    description:
      'Um áudio no WhatsApp, um e-mail com prazo, uma conversa com o ChatGPT. Conecte seus apps e acompanhe tudo num lugar só.',
    image: `${A}/slide-apps.png`,
  },
  {
    key: 'memoria',
    title: 'Memória que evolui com você',
    description:
      'A Jarvi aprende com suas interações e com os dados de apps conectados para construir seu contexto.',
    image: `${A}/slide-memoria.png`,
  },
  {
    key: 'com-ou-sem-ia',
    title: 'Do seu jeito, com ou sem IA',
    description:
      'Crie e edite tarefas manualmente ou com ajuda da IA. Você escolhe o que for mais prático.',
    image: `${A}/slide-com-ou-sem-ia.png`,
    video: { webm: '/assets/videos/ai-mode-jarvi.webm', mp4: '/assets/videos/ai-mode-jarvi.mp4' },
  },
  {
    key: 'conversa',
    title: 'Organize suas ideias conversando com a Jarvi',
    description:
      'Interaja com a Jarvi para clarear prioridades e transformar pensamentos em ações.',
    image: `${A}/slide-conversa.png`,
    video: { webm: '/assets/videos/ai-chat-jarvi.webm', mp4: '/assets/videos/ai-chat-jarvi.mp4' },
  },
  {
    key: 'tema',
    title: 'A experiência com a sua cara',
    description: 'Customize tema e visual para deixar tudo mais leve e agradável no dia a dia.',
    image: `${A}/slide-tema.png`,
    video: { webm: '/assets/videos/themming-demo.webm', mp4: '/assets/videos/themming-demo.mp4' },
  },
];

const SLIDE_DURATION = 6000;

const assistants = [
  { name: 'ChatGPT', logo: `${A}/logo-chatgpt.svg`, size: 30 },
  { name: 'Claude', logo: `${A}/logo-claude.png`, size: 40, rounded: true },
  { name: 'Grokbot', logo: `${A}/logo-grok.svg`, size: 40 },
  { name: 'Gemini', logo: `${A}/logo-gemini.png`, size: 40 },
];

const manageCards = [
  {
    title: 'Lembretes',
    description: 'Ative lembretes de tarefas por WhatsApp ou ligação',
    background: `${A}/card-lembretes-bg.png`,
    kind: 'lembretes' as const,
  },
  {
    title: 'Recorrência',
    description: 'Todo dia, toda semana ou do seu jeito. A tarefa volta sozinha.',
    background: `${A}/card-recorrencia-bg.png`,
    kind: 'recorrencia' as const,
  },
  {
    title: 'Edição com IA',
    description: 'Corrija, melhore, encurte ou expanda qualquer trecho do texto.',
    background: `${A}/card-edicao-bg.png`,
    kind: 'edicao' as const,
  },
];

const noteFeatures = [
  { label: 'Grave suas ideias', Icon: Microphone },
  { label: 'Veja a transcrição', Icon: FileText },
  { label: 'Resuma com IA', Icon: Sparkle },
  { label: 'Gere tarefas', Icon: ListChecks },
];

type HomeV2Props = {
  initialLoginHref?: string;
  initialSignupHref?: string;
};

export default function HomeV2({
  initialLoginHref = `${APP_URL}/`,
  initialSignupHref = `${APP_URL}/criar-conta`,
}: HomeV2Props) {
  const { loginHref, signupHref, goAttributed } = useAttributedLinks(
    'home_v2',
    initialLoginHref,
    initialSignupHref,
  );
  // Reais on the server render; the visitor's currency once the page runs.
  const [currency, setCurrency] = useState<Currency>('BRL');
  useEffect(() => setCurrency(detectCurrency()), []);
  const prices = PRICES[currency];

  // Without store links yet, the store buttons open the web app sign-up.
  const appStoreHref = APP_STORE_URL || signupHref;
  const playStoreHref = PLAY_STORE_URL || signupHref;

  return (
    <main className={pageClassName}>
      <SiteNav loginHref={loginHref} signupHref={signupHref} goAttributed={goAttributed} />

      {/* Hero */}
      <header className={styles.hero}>
        <div className={styles.heroBg} aria-hidden="true">
          <img src={`${A}/hero.jpg`} alt="" className={styles.heroImage} />
          <div className={styles.heroOverlay} />
          <img src={`${A}/hero-curve.svg`} alt="" className={styles.heroCurve} />
        </div>

        <div className={styles.heroContent}>
          <span className={styles.betaTag}>
            <Sparkle size={16} weight="fill" aria-hidden="true" />
            Versão beta
          </span>
          <div className={styles.heroTitleGroup}>
            <h1 className={styles.heroTitle}>
              Sua cabeça não é <br />
              uma lista de tarefas
            </h1>
            <p className={styles.heroLead}>
              Jogue tudo na Jarvi, por voz, texto ou pelos apps que você já usa.{' '}
              <br className={styles.hideOnMobile} />
              Tudo vira tarefa ou anotação, num lugar só.
            </p>
          </div>
        </div>

        <div className={styles.appPreview}>
          <img
            src={`${A}/app-preview.jpg`}
            alt="A tela de tarefas da Jarvi, com a lista do dia e os detalhes de uma tarefa"
            width={1160}
            height={676}
          />
        </div>
      </header>

      <div className={styles.sections}>
        {/* Captura */}
        <section className={styles.capture} aria-labelledby="captura-title">
          <div className={styles.sectionHeader}>
            <span className={`${styles.tag} ${styles.tagSmall}`}>Capture tarefas</span>
            <div className={styles.titleGroup}>
              <h2 id="captura-title" className={styles.h2}>
                Um lugar calmo em meio ao caos
              </h2>
              <p className={`${styles.leadMuted} ${styles.captureLead}`}>
                Ideias que surgem. Pedidos que chegam. Coisas para lembrar. A Jarvi te ajuda a
                capturar tudo e organizar em um só lugar.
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
              Notas inteligentes
            </span>
            <div className={styles.titleGroup}>
              <h2 id="notas-title" className={styles.h2Large}>
                Da ideia solta <br />
                ao que fazer
              </h2>
              <p className={styles.notesLead}>
                Grave uma reflexão, uma conversa ou uma ideia solta. A Jarvi resume o conteúdo e
                transforma os próximos passos em tarefas.
              </p>
            </div>
            <ul className={styles.noteFeatures}>
              {noteFeatures.map(({ label, Icon }) => (
                <li key={label}>
                  <Icon size={28} aria-hidden="true" />
                  {label}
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
                Do seu assistente de IA para a sua lista
              </h2>
              <p className={styles.leadInk}>
                Planejou algo numa conversa com IA? Peça para mandar para a Jarvi. As tarefas chegam
                organizadas, sem copiar e colar.
              </p>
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
                <span className={styles.assistantName}>e mais</span>
              </li>
            </ul>
          </div>
          <AiChatIllustration className={styles.aiIllustration} />
        </section>

        {/* Organize */}
        <section className={styles.manage} aria-labelledby="organize-title">
          <div className={styles.sectionHeader}>
            <span className={`${styles.tag} ${styles.tagMedium}`}>Organização</span>
            <div className={styles.titleGroup}>
              <h2 id="organize-title" className={styles.h2Large}>
                Gerencie sem esforço
              </h2>
              <p className={`${styles.leadInk} ${styles.manageLead}`}>
                A Jarvi reúne tudo o que você precisa para gerenciar suas tarefas sem esforço.
              </p>
            </div>
          </div>
          <div className={styles.manageCards}>
            {manageCards.map((card) => (
              <article
                key={card.title}
                className={styles.manageCard}
                style={{ backgroundImage: `url(${card.background})` }}
              >
                <div className={styles.manageCardText}>
                  <h3 className={styles.h3}>{card.title}</h3>
                  <p>{card.description}</p>
                </div>
                <ManageCardArt kind={card.kind} />
              </article>
            ))}
          </div>
          <p className={styles.manageMore}>E muiiiitas outras funcionalidades a mais.</p>
        </section>

        {/* Celular e relógio */}
        <section className={styles.split} aria-labelledby="mobile-title">
          <DeviceArt className={styles.deviceArt} />
          <div className={styles.splitText}>
            <div className={styles.titleGroup}>
              <h2 id="mobile-title" className={styles.h2}>
                Sua Jarvi em <br />
                dispositivos móveis
              </h2>
              <p className={styles.leadInk}>
                Capture o que importa, onde quer que você esteja. Tudo conectado, sempre em
                sincronia.
              </p>
            </div>
            <StoreButtons appStoreHref={appStoreHref} playStoreHref={playStoreHref} />
          </div>
        </section>

        {/* Planos */}
        <section id="planos" className={styles.plans} aria-labelledby="planos-title">
          <div className={styles.sectionHeader}>
            <span className={styles.tag}>Preços</span>
            <div className={styles.titleGroup}>
              <h2 id="planos-title" className={styles.h2}>
                Seu ritmo, seu plano.
              </h2>
              <p className={`${styles.lead} ${styles.plansLead}`}>
                Organize suas tarefas e notas de graça e migre <br />
                para o Pro quando quiser uma mãozinha extra da Jarvi.
              </p>
            </div>
          </div>
          <div className={styles.planCards}>
            <article className={styles.planCard}>
              <div className={styles.planTop}>
                <h3 className={styles.planName}>Grátis</h3>
                <p className={styles.planDescription}>
                  Todos os recursos essenciais para organizar suas tarefas, com acesso limitado à IA.
                </p>
              </div>
              <div className={styles.planBottom}>
                <span className={styles.planValue}>{prices.free}</span>
                <Button className={`${styles.poppinsButton} ${styles.planDarkCta}`} href={signupHref} size="lg" onClick={(e) => goAttributed(e, 'plan_free')}>
                  Começar grátis
                </Button>
              </div>
            </article>
            <article className={`${styles.planCard} ${styles.planCardPro}`}>
              <div className={styles.planTop}>
                <div className={styles.planNameRow}>
                  <h3 className={styles.planName}>Pro</h3>
                  <span className={styles.planChip}>7 dias grátis</span>
                </div>
                <p className={styles.planDescription}>
                  Acesso ilimitado a todas as conexões e funcionalidades por menos de{' '}
                  {currency === 'BRL' ? 'R$ 1' : 'US$ 0,15'} por dia.
                </p>
              </div>
              <div className={styles.planBottom}>
                <span className={styles.planValueRow}>
                  <span className={styles.planValue}>{prices.pro.annual.perMonth}</span>
                  <span className={styles.planPeriod}>/mês</span>
                </span>
                <Button className={styles.poppinsButton} href={signupHref} size="lg" onClick={(e) => goAttributed(e, 'plan_pro')}>
                  Testar 7 dias grátis
                </Button>
              </div>
            </article>
          </div>
          <a href={PRICING_PATH} className={styles.plansMore}>
            Veja mais detalhes dos planos →
          </a>
        </section>
      </div>

      <CtaFooter signupHref={signupHref} goAttributed={goAttributed} />
    </main>
  );
}

function StoreButtons({ appStoreHref, playStoreHref }: { appStoreHref: string; playStoreHref: string }) {
  return (
    <div className={styles.storeButtons}>
      <a href={appStoreHref} className={styles.darkButton}>
        <img src={`${A}/icon-apple.svg`} alt="" width={20} height={20} />
        App Store
      </a>
      <a href={playStoreHref} className={styles.darkButton}>
        <img src={`${A}/icon-google-play.svg`} alt="" width={20} height={20} />
        Google Play
      </a>
    </div>
  );
}

function Carousel() {
  const [active, setActive] = useState(0);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [ended, setEnded] = useState(false);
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

  // Fixed timer per slide; stops on the last one and offers a replay.
  useEffect(() => {
    if (paused || reducedMotion || ended) return;
    let raf = 0;
    let start: number | null = null;
    const tick = (now: number) => {
      if (start === null) start = now - progressRef.current * SLIDE_DURATION;
      const pct = Math.min((now - start) / SLIDE_DURATION, 1);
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
  }, [active, paused, reducedMotion, ended]);

  // Only the active slide's video plays.
  useEffect(() => {
    videoRefs.current.forEach((video, index) => {
      if (!video) return;
      if (index === active) {
        video.currentTime = 0;
        void video.play().catch(() => {});
      } else {
        video.pause();
      }
    });
  }, [active]);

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
  const playbackLabel = ended ? 'Ver de novo' : paused ? 'Continuar' : 'Pausar';

  return (
    <div className={styles.carousel} aria-roledescription="carrossel" aria-label="Funcionalidades">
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
              aria-roledescription="slide"
              aria-label={`${index + 1} de ${slides.length}: ${item.title}`}
              aria-hidden={index !== active}
              onClick={
                index !== active
                  ? () => {
                      if (!swiped.current) goTo(index);
                    }
                  : undefined
              }
            >
              {item.video ? (
                <video
                  ref={(el) => {
                    videoRefs.current[index] = el;
                  }}
                  muted
                  playsInline
                  loop
                  preload="none"
                  poster={item.image}
                >
                  <source src={item.video.webm} type="video/webm" />
                  <source src={item.video.mp4} type="video/mp4" />
                </video>
              ) : (
                <img src={item.image} alt="" draggable={false} />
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
              aria-label={`Ir para: ${item.title}`}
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
            aria-label="Anterior"
          >
            <CaretLeft size={18} weight="bold" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.playback}
            onClick={() => step(1)}
            disabled={active === slides.length - 1}
            aria-label="Próximo"
          >
            <CaretRight size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className={styles.slideText} aria-live="polite">
        <h3 className={styles.slideTitle}>{slide.title}</h3>
        <p className={styles.slideDescription}>{slide.description}</p>
      </div>
    </div>
  );
}
