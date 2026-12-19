/** Due dates are local calendar days. Converting midnight to UTC can return the previous day. */
export function getLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Weeks start on the locale's first weekday (`getWeekStartsOn`: Monday in
 * pt-BR, Sunday in en-US). `weekStartsOn` is 0 = Sunday … 6 = Saturday.
 */
export function daysSinceWeekStart(date: Date, weekStartsOn: number): number {
  return (date.getDay() - weekStartsOn + 7) % 7;
}

/**
 * Calcula os limites da próxima semana do calendário.
 * "Semana que vem" = o próximo início de semana (segunda-feira em pt-BR)
 * até o fim dessa semana (inclusive).
 * Retorna strings no formato YYYY-MM-DD para comparação.
 */
export function getNextWeekBounds(today: Date, weekStartsOn: number): { start: string; end: string } {
  // Se hoje é o primeiro dia da semana, o próximo início é em 7 dias
  const daysUntilNextWeekStart = 7 - daysSinceWeekStart(today, weekStartsOn);

  const nextWeekStart = new Date(today);
  nextWeekStart.setDate(today.getDate() + daysUntilNextWeekStart);

  // O início da semana seguinte, para comparação exclusiva (< endStr)
  const weekStartAfterNextWeek = new Date(nextWeekStart);
  weekStartAfterNextWeek.setDate(nextWeekStart.getDate() + 7);

  return {
    start: getLocalDateKey(nextWeekStart),
    end: getLocalDateKey(weekStartAfterNextWeek),
  };
}

/**
 * Calcula o intervalo de "esta semana" para tarefas futuras:
 * do dia depois de amanhã até antes do próximo início de semana.
 */
export function getCurrentWeekUpcomingBounds(today: Date, weekStartsOn: number): { start: string; end: string } {
  const dayAfterTomorrow = new Date(today);
  dayAfterTomorrow.setDate(today.getDate() + 2);

  const { start: nextWeekStartStr } = getNextWeekBounds(today, weekStartsOn);

  return {
    start: getLocalDateKey(dayAfterTomorrow),
    end: nextWeekStartStr,
  };
}

// Capture the same week boundaries for the list and any pending reorder.
export function taskDateGroup(now: Date, weekStartsOn: number) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const todayStr = getLocalDateKey(today);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const tomorrowStr = getLocalDateKey(tomorrow);
  const nextWeek = getNextWeekBounds(today, weekStartsOn);

  return (task: { due_date?: string | null; completed?: boolean }) => {
    const date = task.due_date?.split('T')[0];
    if (date === todayStr) return 'hoje';
    if (task.completed) return 'completadas';
    if (!date) return 'semData';
    if (date < todayStr) return 'vencidas';
    if (date === tomorrowStr) return 'amanha';
    if (date < nextWeek.start) return 'estaSemana';
    if (date < nextWeek.end) return 'proximaSemana';
    return 'maisTarde';
  };
}
