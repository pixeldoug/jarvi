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
    start: nextWeekStart.toISOString().split('T')[0],
    end: weekStartAfterNextWeek.toISOString().split('T')[0],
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
    start: dayAfterTomorrow.toISOString().split('T')[0],
    end: nextWeekStartStr,
  };
}

// Capture the same week boundaries for the list and any pending reorder.
export function taskDateGroup(now: Date, weekStartsOn: number) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const todayStr = today.toISOString().split('T')[0];
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const tomorrowStr = tomorrow.toISOString().split('T')[0];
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
