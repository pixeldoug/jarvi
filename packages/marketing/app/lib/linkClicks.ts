import type { MouseEvent as ReactMouseEvent } from 'react';

type LinkClick = (event: ReactMouseEvent<HTMLAnchorElement>) => void;

/** The same handler for a click and for the middle button, which opens a new tab and does not fire `click`. */
export function linkClicks(handler: LinkClick | undefined): { onClick?: LinkClick; onAuxClick?: LinkClick } {
  if (!handler) return {};
  return {
    onClick: handler,
    onAuxClick: (event) => {
      if (event.button === 1) handler(event);
    },
  };
}
