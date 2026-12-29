import { useRef, type RefObject } from 'react';

import { useScene } from './useScene';

/** What the pointer needs from a task row. */
export type TaskHandle = {
  row: HTMLElement;
  box: HTMLElement;
  /** Checks it like a visitor would, without the sound: nobody clicked. */
  check: () => void;
  uncheck: () => void;
};

/** Where the pointer comes from and leaves to, in parts of the window. */
const ENTRY = { x: 0.78, y: 0.9 };
const TRAVEL = 1050;
const PRESS = 140;
const REST = 1300;

/**
 * A pointer that comes in, checks these tasks one by one and leaves, so the
 * visitor sees that the list works. A click on the list stops it for good.
 */
export function useTaskDemo(tasks: RefObject<TaskHandle | null>[]) {
  const windowRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLSpanElement>(null);

  const play = () => {
    const cursor = cursorRef.current;
    const root = windowRef.current;
    if (!cursor || !root) return () => undefined;

    const timers: number[] = [];
    const at = (ms: number, run: () => void) => timers.push(window.setTimeout(run, ms));
    const moveTo = (x: number, y: number) => {
      cursor.style.translate = `${x}px ${y}px`;
    };
    const { width, height } = root.getBoundingClientRect();
    const exit = () => moveTo(width * ENTRY.x, height * ENTRY.y);

    cursor.style.transition = 'none';
    exit();
    cursor.getBoundingClientRect(); // Applies the start before the transition is back.
    cursor.style.transition = '';

    let clock = 350;
    at(clock, () => cursor.setAttribute('data-on', ''));
    for (const { current: task } of tasks) {
      if (!task) continue;
      at(clock, () => {
        const from = root.getBoundingClientRect();
        const box = task.box.getBoundingClientRect();
        moveTo(box.left - from.left + box.width * 0.55, box.top - from.top + box.height * 0.55);
      });
      clock += TRAVEL;
      at(clock - 180, () => task.row.setAttribute('data-pointed', ''));
      at(clock, () => cursor.setAttribute('data-press', ''));
      at(clock + PRESS, () => {
        cursor.removeAttribute('data-press');
        task.check();
      });
      clock += REST;
      at(clock, () => task.row.removeAttribute('data-pointed'));
    }
    at(clock, () => {
      exit();
      cursor.removeAttribute('data-on');
    });

    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      cursor.removeAttribute('data-on');
      cursor.removeAttribute('data-press');
      tasks.forEach(({ current: task }) => task?.row.removeAttribute('data-pointed'));
    };
  };

  const take = useScene({
    root: windowRef,
    trigger: () => tasks.at(-1)?.current?.row,
    threshold: 0.95,
    play,
    reset: () => tasks.forEach(({ current: task }) => task?.uncheck()),
  });

  return { windowRef, cursorRef, take };
}
