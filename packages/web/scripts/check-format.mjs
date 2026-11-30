#!/usr/bin/env node
/**
 * npm run check:format  (packages/web)
 *
 * Self-check for src/i18n/format.ts, no test runner needed: loads the module
 * through Vite (TS, JSON and aliases work) and asserts that
 *   1. every pt-BR preset prints exactly what the app printed before i18n
 *      (the old hand-written helpers are copied below), for every day of a
 *      year, and
 *   2. en-US prints the expected US formats for a few fixed dates.
 * Exits non-zero on the first mismatches.
 */

import { createServer } from 'vite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const eq = (label, actual, expected) => {
  if (actual !== expected) failures.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
};

// ── Pre-i18n pt-BR helpers (verbatim logic from the app) ────────────────────
const PT_MONTH_NAMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const PT_DAY_ABBREV = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const WEEKDAY_NAMES_PT = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const WEEKDAY_LABELS_PT = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const oldShortMonth = (d) => d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '').replace(/^./, (s) => s.toUpperCase());
const oldLongMonth = (d) => d.toLocaleDateString('pt-BR', { month: 'long' }).replace(/^./, (s) => s.toUpperCase());
const old = {
  dayMonth: (d) => `${d.getDate()} ${oldShortMonth(d)}`,
  dayMonthLower: (d) => `${d.getDate()} ${d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}`,
  dayMonthYear: (d) => `${d.getDate()} ${oldShortMonth(d)} ${d.getFullYear()}`,
  dayMonthShortYear: (d) => `${d.getDate()} ${oldShortMonth(d)}, ${String(d.getFullYear()).slice(-2)}`,
  dayLongMonth: (d) => `${d.getDate()} ${oldLongMonth(d)}`,
  longDate: (d) => d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' }),
  numeric: (d) => d.toLocaleDateString('pt-BR'),
  monthYear: (d) => `${PT_MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`,
  weekday: (d) => WEEKDAY_NAMES_PT[d.getDay()],
  weekdayFull: (d) => WEEKDAY_LABELS_PT[d.getDay()],
  weekdayShort: (d) => PT_DAY_ABBREV[d.getDay()],
  weekdayDay: (d) => `${PT_DAY_ABBREV[d.getDay()]}, ${d.getDate()}`,
};

const server = await createServer({
  root,
  configFile: join(root, 'vite.config.ts'),
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});

try {
  const f = await server.ssrLoadModule('/src/i18n/format.ts');
  const pt = 'pt-BR';
  const en = 'en-US';

  // 1. pt-BR parity, every day of 2026
  for (let day = 0; day < 365; day += 1) {
    const d = new Date(2026, 0, 1 + day);
    for (const [preset, fn] of Object.entries(old)) {
      eq(`pt ${preset} ${d.toDateString()}`, f.formatDate(d, preset, pt), fn(d));
    }
  }
  eq('pt weekdayNames short', f.weekdayNames('short', undefined, pt).join(','), 'Seg,Ter,Qua,Qui,Sex,Sáb,Dom');
  eq('pt weekdayNames long', f.weekdayNames('long', undefined, pt).join(','), 'Segunda,Terça,Quarta,Quinta,Sexta,Sábado,Domingo');
  eq('pt weekdayNames short sunday-first', f.weekdayNames('short', 0, pt).join(','), PT_DAY_ABBREV.join(','));
  eq('pt monthNames long', f.monthNames('long', pt).join(','), PT_MONTH_NAMES.join(','));
  eq('pt monthNames short', f.monthNames('short', pt).slice(0, 3).join(','), 'Jan,Fev,Mar');
  eq('pt getWeekStartsOn', f.getWeekStartsOn(pt), 1);
  eq('pt time clock', f.formatTime('9:05', 'clock', pt), '09:05');
  eq('pt time clock iso', f.formatTime(new Date(2026, 10, 3, 14, 5), 'clock', pt), '14:05');
  eq('pt time hours', f.formatTime('14:00', 'hours', pt), '14h00');
  eq('pt time compact', f.formatTime('14:00', 'hoursCompact', pt), '14h');
  eq('pt time compact 30', f.formatTime('14:30', 'hoursCompact', pt), '14h30');
  eq('pt list', f.formatList(['A', 'B', 'C'], 'conjunction', pt), 'A, B e C');
  eq('pt list or', f.formatList(['A', 'B'], 'disjunction', pt), 'A ou B');
  eq('pt currency', f.formatCurrency(2990, 'BRL', undefined, pt), 'R$ 29,90');
  eq('pt number', f.formatNumber(1234.5, undefined, pt), '1.234,5');

  const now = new Date(2026, 10, 3, 12, 0);
  const tomorrow = new Date(2026, 10, 4, 9, 0);
  eq('pt relativeDay today', f.formatRelativeDay(now, { now }, pt), 'Hoje');
  eq('pt relativeDay tomorrow', f.formatRelativeDay(tomorrow, { now }, pt), 'Amanhã');
  eq('pt relativeDay lower', f.formatRelativeDay(tomorrow, { now, lowercase: true }, pt), 'amanhã');
  eq('pt relativeDay fallback', f.formatRelativeDay(new Date(2026, 10, 9), { now }, pt), '9 Nov');
  eq('pt relativeDay no yesterday by default', f.formatRelativeDay(new Date(2026, 10, 2), { now }, pt), '2 Nov');
  eq('pt relativeTime now', f.formatRelativeTime(new Date(now.getTime() - 10_000), { now }, pt), 'agora mesmo');
  eq('pt relativeTime minutes', f.formatRelativeTime(new Date(now.getTime() - 5 * 60_000), { now }, pt), 'há 5 minutos');
  eq('pt relativeTime yesterday', f.formatRelativeTime(new Date(2026, 10, 2, 9), { now }, pt), 'ontem');
  eq('pt relativeTime old', f.formatRelativeTime(new Date(2026, 9, 19, 9), { now }, pt), 'em 19 Out');
  eq('pt local day string', f.formatDate('2026-11-03', 'dayMonth', pt), '3 Nov');

  // 2. en-US
  const d = new Date(2026, 10, 3, 14, 5);
  const expectedEn = {
    dayMonth: 'Nov 3',
    dayMonthLower: 'Nov 3',
    dayMonthYear: 'Nov 3, 2026',
    dayMonthShortYear: 'Nov 3, 26',
    dayLongMonth: 'November 3',
    longDate: 'November 3, 2026',
    numeric: '11/3/2026',
    monthYear: 'November 2026',
    weekday: 'Tuesday',
    weekdayFull: 'Tuesday',
    weekdayShort: 'Tue',
    weekdayDay: 'Tue 3',
  };
  for (const [preset, expected] of Object.entries(expectedEn)) eq(`en ${preset}`, f.formatDate(d, preset, en), expected);
  eq('en weekdayNames short', f.weekdayNames('short', undefined, en).join(','), 'Sun,Mon,Tue,Wed,Thu,Fri,Sat');
  eq('en getWeekStartsOn', f.getWeekStartsOn(en), 0);
  // ICU may use a narrow no-break space before AM/PM.
  const spaced = (value) => value.replace(/[\u202f\u00a0]/g, ' ');
  eq('en time clock', spaced(f.formatTime('9:05', 'clock', en)), '9:05 AM');
  eq('en time compact', spaced(f.formatTime('14:00', 'hoursCompact', en)), '2 PM');
  eq('en time hours', spaced(f.formatTime('14:30', 'hours', en)), '2:30 PM');
  eq('en list', f.formatList(['A', 'B', 'C'], 'conjunction', en), 'A, B, and C');
  eq('en currency', f.formatCurrency(999, 'usd', undefined, en), '$9.99');
  eq('en relativeDay today', f.formatRelativeDay(now, { now }, en), 'Today');
  eq('en relativeTime now', f.formatRelativeTime(new Date(now.getTime() - 10_000), { now }, en), 'just now');
  eq('en relativeTime old', f.formatRelativeTime(new Date(2026, 9, 19, 9), { now }, en), 'on Oct 19');

  // 3. Plurals: pt keeps the app's rule (only 1 is singular).
  const { default: i18n } = await server.ssrLoadModule('/src/i18n/instance.ts');
  eq('pt plural 0', i18n.t('counts.tasks', { count: 0, lng: pt }), '0 tarefas');
  eq('pt plural 1', i18n.t('counts.tasks', { count: 1, lng: pt }), '1 tarefa');
  eq('pt plural 1e6', i18n.t('counts.tasks', { count: 1_000_000, lng: pt }), '1000000 tarefas');
  eq('en plural 1', i18n.t('counts.tasks', { count: 1, lng: en }), '1 task');
  eq('en plural 2', i18n.t('counts.tasks', { count: 2, lng: en }), '2 tasks');
} finally {
  await server.close();
}

if (failures.length) {
  for (const failure of failures.slice(0, 50)) console.error(`fail  ${failure}`);
  console.error(`\ncheck:format: ${failures.length} failure(s).`);
  process.exit(1);
}
console.log('check:format: OK — pt-BR presets match the pre-i18n output, en-US formats as expected.');
