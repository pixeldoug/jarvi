import type ptBR from '../pt-BR/notifications';
import type { CatalogShape } from '../../types';

const notifications = {
  reminder: {
    noDate: 'No date set',
  },
  reminderCall: {
    intro: "Hi! It's Jarvi with a reminder about your task: {{title}}.",
    date: "It's due on {{month}} {{day}}.",
    timeHours: 'Time: {{time}}.',
    timeHoursMinutes: 'Time: {{time}}.',
    outro: 'Open the Jarvi app for more details.',
    fallback:
      "I couldn't load the details of your reminder. Open the Jarvi app to see your task.",
  },
  dailySummary: {
    nameFallback: 'friend',
    thingCount_one: '{{count}} thing',
    thingCount_other: '{{count}} things',
    header: 'Good morning, {{name}}! ☀️',
    intro: 'You have {{things}} to keep an eye on today:',
    remindersIntro: 'Today you have {{things}} to remember:',
    todayLine: 'Today: {{list}}',
    remindersLine: 'Reminders: {{list}}',
    footer: 'Have a great day! 💜',
    noTasksDueToday: 'nothing due today',
    andMore: 'and {{count}} more',
    itemAtTime: '{{title}} at {{time}}',
    itemWithDue: '{{title}} ({{due}})',
    due: {
      today: 'Due today',
      tomorrow: 'Due tomorrow',
      yesterday: 'Was due yesterday',
      weekday: 'Due {{weekday}}',
      pastWeekday: 'Was due {{weekday}}',
      date: 'Due {{date}}',
      pastDate: 'Was due {{date}}',
    },
  },
  weeklyPlanning: {
    nameFallback: 'friend',
    preview:
      "Hi, {{name}}! 💜 A new week starts tomorrow. Want to get ready?\n\nIf you'd like, tell me *3 things* you need to get done by Friday. Audio or text, either works. I'll write them down. It only takes 2 minutes.\n\nIt helps you start the week with a clearer head.\n\nLater you can review and organize everything on your computer.\n\nℹ️ If you'd rather stop getting these reminders, just let me know.",
  },
  pendingTask: {
    noOriginalText: 'No original text.',
    noSummary: "The AI didn't provide a summary.",
    description: '{{summary}}\n\n---\nOriginal context ({{source}}):\n{{context}}',
  },
  gmail: {
    noSubject: '(no subject)',
  },
  googleCalendar: {
    untitledEvent: '(no title)',
    eventDescription: 'Task created in Jarvi.',
  },
} satisfies CatalogShape<typeof ptBR>;

export default notifications;
