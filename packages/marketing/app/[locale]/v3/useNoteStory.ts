import { useRef, useState } from 'react';

import { useScene } from './useScene';

/** Talking, waiting for the summary, reading it. */
export type NoteStage = 'listening' | 'generating' | 'ready';

const FIRST_WORD = 500;
const BEFORE_STOP = 650;
const GENERATING = 2300;

/** A bit faster than talking, with a breath at the punctuation. */
const wordTime = (word: string) => 72 + word.length * 10 + (/[.,!]$/.test(word) ? 140 : 0);

/**
 * The note from the first word to the summary: the transcript comes in word by
 * word, the summary is written, the summary is there. Without JavaScript or
 * with reduced motion the note is just ready.
 */
export function useNoteStory(words: string[]) {
  const noteRef = useRef<HTMLDivElement>(null);
  const viewsRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<NoteStage>('ready');
  const [spoken, setSpoken] = useState(0);
  const [seconds, setSeconds] = useState(0);

  const rewind = () => {
    setStage('listening');
    setSpoken(0);
    setSeconds(0);
  };

  const play = () => {
    const timers: number[] = [];
    const at = (ms: number, run: () => void) => timers.push(window.setTimeout(run, ms));

    let clock = FIRST_WORD;
    words.forEach((word, i) => {
      at(clock, () => setSpoken(i + 1));
      clock += wordTime(word);
    });
    clock += BEFORE_STOP;
    for (let second = 1; second * 1000 < clock; second += 1) at(second * 1000, () => setSeconds(second));
    at(clock, () => setStage('generating'));
    at(clock + GENERATING, () => setStage('ready'));

    return () => timers.forEach((timer) => window.clearTimeout(timer));
  };

  const take = useScene({
    root: noteRef,
    trigger: () => viewsRef.current,
    threshold: 0.35,
    prepare: rewind,
    play,
    reset: rewind,
  });

  /** A click on the note goes straight to the summary. */
  const skip = () => {
    take();
    setStage('ready');
  };

  return { noteRef, viewsRef, stage, spoken, seconds, skip };
}
