/**
 * Capitalize the first letter of a task title. Leaves the rest unchanged.
 * `locale` only matters for language-specific casing rules; pt-BR and en-US
 * give the same result, so callers may omit it.
 */
export function capitalizeTaskTitle(title: string, locale: string = 'pt-BR'): string {
  const trimmed = title.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toLocaleUpperCase(locale) + trimmed.slice(1);
}
