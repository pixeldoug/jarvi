/**
 * Scheduled messages and other text the server writes for the user without a
 * request: task reminders (WhatsApp template variable + spoken call), Resumo
 * do Dia, Planejamento Semanal, pending-task descriptions, Gmail fallbacks.
 *
 * Template variables and previews must be written in the language of the
 * Meta template actually sent (pickTemplate(...).locale), not blindly in the
 * user's locale: an en-US user whose English template is not configured yet
 * gets the Portuguese template, so its variables stay in Portuguese.
 * pt-BR is the source.
 */
const notifications = {
  reminder: {
    /** {{2}} of the task_reminder template when the task has no date/time. */
    noDate: 'Sem data definida',
  },
  /** Sentences spoken by the reminder call (Twilio <Say>). */
  reminderCall: {
    intro: 'Olá! Aqui é a Jarvi com um lembrete da sua tarefa: {{title}}.',
    date: 'Data prevista: dia {{day}} de {{month}}.',
    timeHours: 'Horário: {{hours}} horas.',
    timeHoursMinutes: 'Horário: {{hours}} horas e {{minutes}} minutos.',
    outro: 'Abra o aplicativo Jarvi para ver mais detalhes.',
    fallback:
      'Não foi possível carregar os detalhes do seu lembrete. Abra o aplicativo Jarvi para ver sua tarefa.',
  },
  dailySummary: {
    /** {{1}} when the person has no usable first name. */
    nameFallback: 'tudo bem',
    /** {{2}}: how many items. */
    thingCount_one: '{{count}} coisa',
    thingCount_other: '{{count}} coisas',
    header: 'Bom dia, {{name}}! ☀️',
    intro: 'Você tem {{things}} para ficar de olho hoje:',
    remindersIntro: 'Hoje você tem {{things}} para se lembrar:',
    todayLine: 'Hoje: {{list}}',
    remindersLine: 'Lembretes: {{list}}',
    footer: 'Tenha um bom dia! 💜',
    /** Hoje line when falling back to the full template without tasks due today. */
    noTasksDueToday: 'nada com vencimento hoje',
    /** Tail of a truncated list: "… · e mais 3". */
    andMore: 'e mais {{count}}',
    itemAtTime: '{{title}} às {{time}}',
    itemWithDue: '{{title}} ({{due}})',
    due: {
      today: 'Vence hoje',
      tomorrow: 'Vence amanhã',
      yesterday: 'Venceu ontem',
      weekday: 'Vence {{weekday}}',
      pastWeekday: 'Venceu {{weekday}}',
      date: 'Vence {{date}}',
      pastDate: 'Venceu {{date}}',
    },
  },
  weeklyPlanning: {
    /** {{1}} when the person has no usable first name. */
    nameFallback: 'tudo bem',
    /** Stored preview mirroring the approved sunday_reminder template (text kept as approved). */
    preview:
      'Olá, {{name}}! 💜 Amanhã é uma nova semana. Quer se preparar?\n\nSe quiser, me conta *3 coisas* que vc precisa resolver até sexta. Pode ser áudio ou texto. Eu anoto. Leva só 2 minutos.\n\nIsso já ajuda a começar a semana com mais clareza.\n\nVc pode depois ver e organizar tudo melhor pelo computador.\n\nℹ️ Se não quiser mais receber esses lembretes, é so falar.',
  },
  /** Description of a task created from a pending WhatsApp/Gmail suggestion. */
  pendingTask: {
    noOriginalText: 'Sem texto original.',
    noSummary: 'Resumo não informado pela IA.',
    description: '{{summary}}\n\n---\nContexto original ({{source}}):\n{{context}}',
  },
  gmail: {
    noSubject: '(sem assunto)',
  },
  googleCalendar: {
    /** Title of the task of a Google event that has none. */
    untitledEvent: '(sem título)',
    /** Description of the event Jarvi writes for a task. */
    eventDescription: 'Tarefa criada na Jarvi.',
  },
};

export default notifications;
