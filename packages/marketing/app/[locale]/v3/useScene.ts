import { useEffect, useRef, type RefObject } from 'react';

type SceneOptions = {
  /** The whole piece: the scene resets once it is off the screen. */
  root: RefObject<HTMLElement | null>;
  /** What has to be well in view for the scene to start. */
  trigger: () => Element | null | undefined;
  /** How much of the trigger has to be in view. */
  threshold: number;
  /** Puts the first frame in place, before the visitor arrives. */
  prepare?: () => void;
  /** Runs the scene. Returns what stops it. */
  play: () => () => void;
  /** Back to the first frame, for the next visit. */
  reset: () => void;
};

/** How often to look while the trigger comes into view. */
const STEPS = Array.from({ length: 20 }, (_, i) => (i + 1) / 20);

/**
 * Plays a scene when the visitor scrolls to it, and again on a later visit.
 * Returns `take`: the visitor touched the piece, so it is theirs from then on.
 * With reduced motion nothing plays and the piece stays as it was rendered.
 */
export function useScene(options: SceneOptions) {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const stop = useRef<(() => void) | null>(null);
  const taken = useRef(false);

  useEffect(() => {
    const { root, trigger, threshold } = latest.current;
    const target = trigger();
    if (!root.current || !target || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    latest.current.prepare?.();

    const arriving = new IntersectionObserver(
      ([entry]) => {
        // On a short screen (a phone on its side) the trigger may never show that much.
        const most = (entry.rootBounds?.height ?? window.innerHeight) / entry.boundingClientRect.height;
        const enough = entry.intersectionRatio >= Math.min(threshold, most * 0.8);
        if (!entry.isIntersecting || !enough || stop.current || taken.current) return;
        stop.current = latest.current.play();
      },
      { rootMargin: '-10% 0px -16% 0px', threshold: STEPS.map((step) => step * threshold) },
    );
    const leaving = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting || !stop.current || taken.current) return;
      stop.current();
      stop.current = null;
      latest.current.reset();
    });
    arriving.observe(target);
    leaving.observe(root.current);
    return () => {
      arriving.disconnect();
      leaving.disconnect();
      stop.current?.();
      stop.current = null;
    };
  }, []);

  return () => {
    if (taken.current) return;
    taken.current = true;
    stop.current?.();
  };
}
