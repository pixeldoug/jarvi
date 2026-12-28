/**
 * The app's task completion celebration (packages/web, completionCelebration.ts):
 * the same sound and the same confetti burst around the checkbox.
 */

const SOUND_URL = '/assets/v3/task-complete.mp3';
const SOUND_VOLUME = 0.45;
const VIOLET = '#6137f3';
const COLORS = [VIOLET, '#cdbdfc', '#fbbf24', '#4ade80', '#60a5fa', '#f87171'];
const PARTICLES = 14;
/** Size of the app's checkbox, which the particle sizes were drawn for. */
const APP_BOX = 24;

let sound: HTMLAudioElement | null = null;

const between = (min: number, max: number) => min + Math.random() * (max - min);

/** Loads the sound ahead of the first task, so the first one isn't late. */
export function preloadTaskSound() {
  if (sound) return;
  // On iPhone: does not stop the visitor's music and respects the silent switch.
  const { audioSession } = navigator as Navigator & { audioSession?: { type: string } };
  if (audioSession) audioSession.type = 'ambient';
  sound = new Audio(SOUND_URL);
  sound.preload = 'auto';
  sound.volume = SOUND_VOLUME;
}

function playTaskSound() {
  preloadTaskSound();
  if (!sound) return;
  // Tasks checked back to back restart the sound instead of skipping it.
  sound.currentTime = 0;
  void sound.play().catch(() => undefined);
}

function piece(layer: HTMLElement, width: number, height: number, style: Partial<CSSStyleDeclaration>) {
  const el = document.createElement('span');
  Object.assign(el.style, {
    position: 'absolute',
    left: `${-width / 2}px`,
    top: `${-height / 2}px`,
    width: `${width}px`,
    height: `${height}px`,
    ...style,
  });
  layer.appendChild(el);
  return el;
}

function burstConfetti(box: HTMLElement) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const rect = box.getBoundingClientRect();
  const scale = rect.width / APP_BOX;

  // On the body: the card clips what leaves it.
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    position: 'fixed',
    left: `${rect.left + rect.width / 2}px`,
    top: `${rect.top + rect.height / 2}px`,
    width: '0',
    height: '0',
    pointerEvents: 'none',
    zIndex: '9999',
  });
  document.body.appendChild(layer);

  piece(layer, rect.width, rect.width, { boxSizing: 'border-box', borderRadius: '50%', border: `2px solid ${VIOLET}` }).animate(
    [
      { transform: 'scale(0.7)', opacity: 0.55 },
      { transform: 'scale(1.9)', opacity: 0 },
    ],
    { duration: 480, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' },
  );

  const bursts = Array.from({ length: PARTICLES }, (_, i) => {
    const strip = i % 3 === 0;
    const width = (strip ? 3 : between(4, 6)) * scale;
    // Evenly around the box with some jitter, so it never clumps on one side.
    const angle = (i / PARTICLES) * Math.PI * 2 + between(-0.25, 0.25);
    const distance = rect.width * 1.3 * between(0.75, 1.15);
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance;
    const spin = between(-200, 200);
    return piece(layer, width, strip ? 8 * scale : width, {
      borderRadius: strip ? '2px' : '50%',
      background: COLORS[i % COLORS.length],
    }).animate(
      [
        { transform: 'translate(0, 0) rotate(0deg) scale(0.3)', opacity: 1 },
        { transform: `translate(${x}px, ${y}px) rotate(${spin * 0.7}deg) scale(1)`, opacity: 1, offset: 0.55 },
        // A little gravity on the way out.
        { transform: `translate(${x * 1.12}px, ${y * 1.12 + 10 * scale}px) rotate(${spin}deg) scale(0.5)`, opacity: 0 },
      ],
      { duration: between(620, 820), delay: between(0, 40), easing: 'cubic-bezier(0.15, 0.75, 0.35, 1)', fill: 'forwards' },
    ).finished;
  });
  void Promise.allSettled(bursts).then(() => layer.remove());
}

export function celebrateTask(box: HTMLElement, { silent = false } = {}) {
  if (!silent) playTaskSound();
  burstConfetti(box);
}
