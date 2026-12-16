/**
 * English (en-US) descriptions for the agent's tool schemas.
 *
 * The schemas themselves (names, types, enums, required fields, strict
 * patterns) are defined once in tools.ts / taskRecurrenceReminder.ts. For an
 * en-US user only the model-facing DESCRIPTIONS are swapped, so the tools
 * behave identically and the pt-BR schemas (part of the cached prompt prefix)
 * stay byte-identical.
 *
 * Param keys are dot paths inside `parameters.properties`; `items` steps into
 * an array's item schema (e.g. `reminders.items.channel`).
 */
import type { ChatCompletionTool } from 'openai/resources/chat/completions';
import type { ToolName } from './types';

interface ToolTextOverlay {
  description: string;
  params?: Record<string, string>;
}

const RECURRENCE_PARAMS: Record<string, string> = {
  recurrence_type:
    'How the task repeats. REQUIRED whenever the user asks for repetition — NEVER omit it when they ask for a recurring task. Use "monthly" with monthDay in recurrence_config for "on the Xth of every month". Use "daily" for "every day". Use "weekly" with daysOfWeek for specific days. Use "none" for a one-off task or to remove the repeat.',
  recurrence_config:
    'Repeat settings. REQUIRED together with recurrence_type (never one without the other when the task repeats). Always include until: { type: "never" } unless the user asks for an end date. monthly: { monthDay: 15, until: { type: "never" } }. weekly: { daysOfWeek: [1], until: { type: "never" } } (0=Sun…6=Sat). daily/weekdays: { until: { type: "never" } }.',
  'recurrence_config.monthDay': 'Day of the month (1-31), required for monthly.',
  'recurrence_config.daysOfWeek': 'Days of the week (0=Sun…6=Sat) for weekly/weekdays.',
  'recurrence_config.timeOfDay': 'Part of the day when there is no exact time.',
  'recurrence_config.time': 'HH:MM time for repeats that use a fixed hour.',
  'recurrence_config.everyHours': 'Interval in hours for recurrence_type hourly.',
  'recurrence_config.until.date': 'YYYY-MM-DD when type=onDate.',
  recurrence_until: 'Last day of the repeat (YYYY-MM-DD), or omit/null for no end date.',
};

const REMINDER_PARAMS: Record<string, string> = {
  reminders:
    'Notifications the user RECEIVES (WhatsApp or phone call). Required when they say "remind me" / "let me know". Do NOT use this instead of due_date or recurrence_*. E.g. "remind me on the 5th of every month" → relative on the due day + channel whatsapp (and a time on the task). "remind me 1 day before" → offset amount=1. A fixed daily/weekly reminder → type=recurring with frequency daily/weekly.',
  'reminders.items.channel': 'Delivery channel. Default whatsapp when the user does not say.',
  'reminders.items.scheduledAt': 'Local datetime YYYY-MM-DDTHH:mm for an absolute reminder.',
  'reminders.items.time': 'HH:mm for a recurring reminder.',
  'reminders.items.weekday': '0=Sun…6=Sat, required when frequency=weekly.',
};

const TOOL_TEXT_EN: Partial<Record<ToolName, ToolTextOverlay>> = {
  create_task: {
    description: 'Creates a new task for the user.',
    params: {
      title: 'Task title (short and descriptive).',
      description:
        'Direct description in Markdown: `- ` bullets with short, whole sentences (one idea per bullet, 8 to 20 words) holding the concrete data (names, amounts, dates, contacts, links, codes), the decisions, what is left to do and the context that gives them meaning. Not a paragraph and not loose words; no repeating the title/due date/time and no narration padding ("you said that"). Omit the field when there is nothing beyond the title. Second person ("you"), never "the user". Use absolute dates (MM/DD/YYYY), never "today"/"tomorrow"/"yesterday" — the text is reread days later.',
      priority: 'Priority',
      due_date:
        'Due date in YYYY-MM-DD format. Convert relative deadlines such as "tomorrow", "within 7 days", "in 7 days" using the current calendar.',
      time:
        'Time in HH:MM format (24h). ALWAYS extract and convert times the user says: "1:30 pm"→"13:30", "9am"→"09:00", "9:45 am"→"09:45", "at 2"→"14:00" (afternoon by context), "noon"→"12:00", "midnight"→"00:00". Do NOT confuse with durations ("in 2 hours", "for 3 hours").',
      category: 'Task category',
      ...RECURRENCE_PARAMS,
      ...REMINDER_PARAMS,
    },
  },
  update_task: {
    description: 'Updates fields of an existing task.',
    params: {
      task_id: 'ID of the task to update',
      description:
        'Full updated description in structured Markdown (## headings, - lists, - [ ] checklists). Second person ("you"), never "the user". Rewrite the whole document coherently: keep the facts in Context/Updates, but rethink Next steps so it lists only actions still pending. New lines are short, whole sentences: one idea per bullet, 8 to 20 words, with the context they need, no narration padding ("you said that") and no repeating what is already written. Task attachments are kept automatically by the system. Use absolute dates (MM/DD/YYYY), never "today"/"tomorrow"/"yesterday". Use null to clear only when there are no attachments.',
      priority: 'Priority, or null to clear',
      due_date: 'Due date in YYYY-MM-DD format, or null to remove the date',
      time:
        'Time in HH:MM format (24h), or null to remove the time. Convert what the user says: "1:30 pm"→"13:30", "9am"→"09:00", "at 2 pm"→"14:00", "noon"→"12:00".',
      category: 'Category, or null to clear',
      recurrence_type: RECURRENCE_PARAMS.recurrence_type,
      recurrence_config: RECURRENCE_PARAMS.recurrence_config,
      'recurrence_config.monthDay': RECURRENCE_PARAMS['recurrence_config.monthDay'],
      'recurrence_config.daysOfWeek': RECURRENCE_PARAMS['recurrence_config.daysOfWeek'],
      'recurrence_config.timeOfDay': RECURRENCE_PARAMS['recurrence_config.timeOfDay'],
      'recurrence_config.time': RECURRENCE_PARAMS['recurrence_config.time'],
      'recurrence_config.everyHours': RECURRENCE_PARAMS['recurrence_config.everyHours'],
      'recurrence_config.until.date': RECURRENCE_PARAMS['recurrence_config.until.date'],
      recurrence_until: 'Last day of the repeat (YYYY-MM-DD), or null to remove it.',
      ...REMINDER_PARAMS,
    },
  },
  complete_task: { description: 'Marks a task as completed.' },
  delete_task: { description: 'Permanently deletes a task.' },
  search_tasks: {
    description:
      "Searches the user's tasks in the database when the information is NOT in the task sections already shown in the context. Use it for: details of a task that only appears in the INDEX, periods beyond the next 7 days (\"what do I have in July?\"), searching by text/category/priority, or completed tasks. Do NOT use it when the task is already shown in detail in the context — answer directly to avoid latency.",
    params: {
      query: 'Text to look for in the title and description (case-insensitive).',
      category: 'Filter by exact category.',
      priority: 'Filter by priority.',
      due_from: 'Start of the period (YYYY-MM-DD), inclusive.',
      due_to: 'End of the period (YYYY-MM-DD), inclusive.',
      include_completed: 'If true, includes completed tasks. Default: false.',
      limit: 'Maximum number of results (default 20, max 50).',
    },
  },
  update_memory: {
    description:
      "Updates the user's memory profile. The summary field must hold ALL accumulated knowledge — always merge with the previous memory, never drop anything.",
    params: {
      summary:
        "The user's complete, accumulated profile: relationships, preferences, habits, personal and work context. Third person, in US English.",
    },
  },
  create_category: {
    description: "Creates a new category to organize the user's tasks.",
    params: {
      name: 'Category name',
      color: 'Hex color (e.g. #FF5733)',
      icon: 'Category icon',
    },
  },
  update_category: {
    description: 'Updates an existing category. Renaming carries over to every task automatically.',
    params: {
      category_id: 'ID of the category to update',
      name: 'New name',
      color: 'New hex color',
      icon: 'New icon',
      visible: 'Visible in the sidebar',
    },
  },
  delete_category: {
    description: 'Deletes a category. Its tasks are left without a category.',
    params: { category_id: 'ID of the category to delete' },
  },
  show_category: {
    description:
      'Shows an existing category as a clickable artifact in the chat. Use it whenever you mention or recommend an existing category.',
    params: { category_id: 'ID of the category to show' },
  },
  scan_gmail: {
    description:
      "Reads the user's recent Gmail emails and creates task suggestions for emails that need action. Use it when the user asks to check Gmail, check their email, see if there's anything in their inbox, or any variation of that.",
  },
  search_web: {
    description:
      'Searches the web for an outside fact needed to unblock a task: an official deadline, phone number, address, opening hours, whether a place offers a service. Do not use it for opinions, generic how-tos, or anything the user already said. At most 2 searches per turn. After you get the result, save the useful facts in the task description with update_task and keep the chat short.',
    params: {
      query:
        'A specific query in English, with city/state/country when it is local (e.g. "MRI clinic Austin TX phone", "IRS tax filing deadline 2026").',
    },
  },
  offer_choices: {
    description:
      'Shows the question as a quick-reply artifact (tappable buttons) in the web chat. Use it ONLY when you need an answer now and already have 2 to 5 concrete options. One question per turn. Good for a due date, a reminder, insurance, which clinic, yes/no, today/this week/all. Do NOT write the options as bullets in the text. Do NOT use it to list tasks or facts, or as a form with several fields at once.',
    params: {
      question: 'The concrete question shown above the buttons (e.g. "In-network or out-of-pocket?").',
      choices:
        '2 to 5 short options (up to ~80 characters) the person can tap. E.g. ["Today","Tomorrow","This week"]; ["In-network","Out-of-pocket"]; ["Downtown clinic","Northside clinic"].',
    },
  },
  update_notification_settings: {
    description:
      'Turns on, turns off, or changes the time of the proactive WhatsApp messages Jarvi sends: the "Daily summary" (daily_summary, every morning) and the "Weekly planning" (weekly_planning, every Sunday evening). Use it when the person says things like "stop the Sunday reminder", "stop sending me the summary", "send the weekly plan at 8pm", "start sending the summary again". Not for task reminders (use update_task). The time is always in the person\'s time zone — NEVER ask for the time zone. The system confirms on its own; do not repeat the confirmation.',
    params: {
      notification:
        'weekly_planning = Weekly planning (Sunday). daily_summary = Daily summary (morning). "Sunday reminder", "weekly plan", "the 3 things for the week" → weekly_planning; "summary", "Jarvi\'s good morning", "daily summary" → daily_summary.',
      enabled: 'true to start receiving again, false to stop. Omit when only the time changes.',
      time:
        'New send time in HH:MM (24h), in the person\'s time zone: "8pm"→"20:00", "7:30 am"→"07:30". Omit when only turning it on/off.',
    },
  },
  complete_onboarding_journey: {
    description:
      'Closes the onboarding first-tasks journey. Call it ONCE, on the web only, when the triad (what / when / how to remind) of the LAST task in the queue is settled. No parameters. Returns the organized tasks so you can wrap up the conversation. Do NOT call it in normal conversations outside onboarding.',
  },
};

type SchemaNode = Record<string, unknown> & {
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
};

function nodeAt(root: SchemaNode, path: string): SchemaNode | undefined {
  let node: SchemaNode | undefined = root;
  for (const segment of path.split('.')) {
    if (!node) return undefined;
    node = segment === 'items' ? node.items : node.properties?.[segment];
  }
  return node;
}

/** Deep copy of `tool` with English descriptions (unknown paths are ignored). */
export function localizeToolEnUS(tool: ChatCompletionTool): ChatCompletionTool {
  if (tool.type !== 'function') return tool;
  const overlay = TOOL_TEXT_EN[tool.function.name as ToolName];
  if (!overlay) return tool;
  const parameters = tool.function.parameters
    ? (JSON.parse(JSON.stringify(tool.function.parameters)) as SchemaNode)
    : undefined;
  if (parameters && overlay.params) {
    for (const [path, description] of Object.entries(overlay.params)) {
      const node = nodeAt(parameters, path);
      if (node) node.description = description;
    }
  }
  return {
    ...tool,
    function: {
      ...tool.function,
      description: overlay.description,
      ...(parameters ? { parameters } : {}),
    },
  };
}
