import type { KeyboardEvent } from 'react';

/** Let the input method handle candidate selection before app shortcuts.
 * Safari may end composition just before delivering the confirming Enter. */
export function isComposing(event: KeyboardEvent): boolean {
  return (
    event.nativeEvent.isComposing ||
    (event.key === 'Enter' && event.nativeEvent.keyCode === 229)
  );
}
