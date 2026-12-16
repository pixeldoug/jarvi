import { useLayoutEffect, useState } from 'react';

const supportsFieldSizing =
  typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

// These fields have no border. CSS controls their min/max heights in both paths.
function fit(field: HTMLTextAreaElement) {
  field.style.height = 'auto';
  field.style.height = `${field.scrollHeight}px`;
}

/** Ref for a controlled textarea styled with field-sizing: content.
 * Only observe older browsers. A callback ref also handles fields that mount
 * after a transition or swap between composer modes with the same value. */
export function useAutoSizeTextarea(value: string) {
  const [field, setField] = useState<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    if (field) fit(field);
  }, [field, value]);

  useLayoutEffect(() => {
    if (!field) return;
    let width = field.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (width === field.offsetWidth) return;
      width = field.offsetWidth;
      fit(field);
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [field]);

  return supportsFieldSizing ? undefined : setField;
}
