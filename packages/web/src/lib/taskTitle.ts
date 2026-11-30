import { toLocaleUpper } from '../i18n';

/** Capitalize the first letter of a task title (in the UI language). Leaves the rest unchanged. */
export function capitalizeTaskTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return trimmed;
  return toLocaleUpper(trimmed.charAt(0)) + trimmed.slice(1);
}
