/**
 * Backend-owned confirmations.
 *
 * With `profile.reliableExecution`, the text that tells the user what was
 * created / edited / completed / deleted is generated HERE, from the
 * operations record — never by the model. The model's own text is passed
 * through a sentence gate that drops confirmation claims (they are either
 * redundant or, worse, false) and keeps everything else: questions, advice,
 * briefings.
 *
 * Both channels use the same rules; only the surface formatting differs
 * (WhatsApp has no task card, so it echoes title + date; web has the card, so
 * a successful create says nothing and edits stay short). Multi-task batches
 * always distinguish successes from failures.
 *
 * Tools that are not writes from the user's point of view (search_web,
 * offer_choices, complete_onboarding_journey, show_*) never produce a
 * confirmation and never count as "a write happened" for the claim gate.
 */

import { t, tDynamic, hasTranslation } from '../../../i18n';
import {
  CREATION_CLAIM_REGEX,
  CREATION_CLAIM_REGEX_EN,
  UPDATE_CLAIM_REGEX,
  UPDATE_CLAIM_REGEX_EN,
} from './guardrails';
import { clockLabel } from './clock';
import { joinItems, resolveAgentLocale, type Locale } from './locale';
import { formatDueDateLabel } from './time';
import { withoutPlaceholderName } from '../../../utils/placeholderName';
import type { AgentOperation, AgentOperationEntity, ChannelProfile } from './types';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

// Labels live in the `agent.confirm` catalog (i18n/locales/<locale>/agent.ts).

function priorityLabel(priority: string, locale: Locale): string {
  const key = `agent.confirm.priorities.${priority}`;
  return hasTranslation(key) ? tDynamic(locale, key) : priority;
}

export function fieldLabel(path: string, locale: Locale = 'pt-BR'): string {
  const root = path.split(/[.[]/)[0];
  const key = `agent.confirm.fields.${root}`;
  return hasTranslation(key) ? tDynamic(locale, key) : root;
}

const WRITE_TASK_TOOLS = new Set(['create_task', 'update_task', 'complete_task', 'delete_task']);
const WRITE_CATEGORY_TOOLS = new Set(['create_category', 'update_category', 'delete_category']);

const WRITE_SETTINGS_TOOLS = new Set(['update_notification_settings']);

export function isWriteTool(tool: string): boolean {
  return (
    WRITE_TASK_TOOLS.has(tool) ||
    WRITE_CATEGORY_TOOLS.has(tool) ||
    WRITE_SETTINGS_TOOLS.has(tool) ||
    tool === 'update_memory'
  );
}

/**
 * One sentence for a notification-settings change. Same on both surfaces —
 * the settings page mirrors it, so the person recognises the wording.
 */
function notificationSentence(op: AgentOperation, locale: Locale): string {
  const id = op.entity?.id;
  // The name is resolved from the stable id so it follows the reader's language.
  const name =
    id === 'weekly_planning' || id === 'daily_summary'
      ? t(locale, id === 'weekly_planning' ? 'agent.notifications.weekly_planning' : 'agent.notifications.daily_summary')
      : (op.entity?.title ?? t(locale, 'agent.confirm.notification.fallbackName'));
  const enabled = op.persisted?.enabled;
  const time = typeof op.persisted?.time === 'string' ? clockLabel(op.persisted.time, locale) : null;
  const isWeekly = id === 'weekly_planning';

  if (enabled === false) return t(locale, 'agent.confirm.notification.off', { name });
  if (time) {
    return t(locale, isWeekly ? 'agent.confirm.notification.timeWeekly' : 'agent.confirm.notification.timeDaily', {
      name,
      time,
    });
  }
  return t(locale, 'agent.confirm.notification.on', { name });
}

/** Tools whose outcome the user must be told about (memory stays silent by design). */
function isUserVisibleWrite(op: AgentOperation): boolean {
  return op.kind === 'write' && op.tool !== 'update_memory';
}

// ---------------------------------------------------------------------------
// Title / change formatting per surface
// ---------------------------------------------------------------------------

type Surface = 'plain' | 'markdown';

function quote(title: string | undefined, surface: Surface, locale: Locale = 'pt-BR'): string {
  const text = (title ?? '').trim();
  if (!text) return t(locale, 'agent.confirm.theTask');
  return surface === 'plain' ? `*${text}*` : `"${text}"`;
}

/**
 * Structured reference to a task inside backend text. The web renders it as
 * the inline task mention (clickable, opens the task); anything else falls
 * back to the quoted title. Format: `{{task:<id>|<title>}}`.
 */
export const TASK_REF_REGEX = /\{\{task:([^|}]*)\|([^}]*)\}\}/g;

export function taskRef(
  entity: AgentOperationEntity | undefined,
  surface: Surface,
  locale: Locale = 'pt-BR',
): string {
  const title = (entity?.title ?? '').trim();
  if (surface !== 'markdown' || !entity?.id || !title) return quote(title, surface, locale);
  return `{{task:${entity.id}|${title.replace(/[|}]/g, ' ')}}}`;
}

// ---------------------------------------------------------------------------
// Task references written by the MODEL
// ---------------------------------------------------------------------------

/**
 * Tasks the model is allowed to reference this turn: everything in the prompt
 * (active list, focused task) plus whatever a tool returned (search_tasks,
 * create/update results). Anything else is a hallucinated id and must not
 * become a clickable mention.
 */
export type KnownTasks = Map<string, string>;

/**
 * Resolve `{{task:id|title}}` tokens the model wrote. A known id keeps the
 * token (with the persisted title, so display never drifts from the task);
 * an unknown id — or a plain surface — falls back to the bare title. Tokens
 * without a title are dropped rather than shown raw.
 */
export function resolveTaskRefs(text: string, known: KnownTasks, surface: Surface): string {
  return text.replace(TASK_REF_REGEX, (_m, rawId: string, rawTitle: string) => {
    const id = rawId.trim();
    const title = rawTitle.trim();
    const persisted = id ? known.get(id) : undefined;
    if (surface === 'markdown' && persisted) {
      return `{{task:${id}|${persisted.replace(/[|}]/g, ' ')}}}`;
    }
    if (surface === 'markdown' && !persisted) {
      console.warn('[TaskRef] unknown id from model, downgraded to text id=%s title=%s', id, title);
    }
    return title || persisted || '';
  });
}

/**
 * Streaming variant of `resolveTaskRefs`: holds back text from `{{` until the
 * token closes (or turns out not to be one), so the client never renders a
 * half-written token. Everything else streams through untouched.
 */
export class TaskRefGuard {
  private buffer = '';

  constructor(
    private readonly known: KnownTasks,
    private readonly surface: Surface,
    private readonly emit: (chunk: string) => void,
  ) {}

  push(delta: string): void {
    if (!delta) return;
    this.buffer += delta;
    this.drain(false);
  }

  flush(): void {
    this.drain(true);
  }

  private drain(final: boolean): void {
    let out = '';
    while (this.buffer.length > 0) {
      const open = this.buffer.indexOf('{{');
      if (open === -1) {
        // A lone trailing "{" may be the start of "{{" — keep it back.
        const hold = !final && this.buffer.endsWith('{') ? 1 : 0;
        out += this.buffer.slice(0, this.buffer.length - hold);
        this.buffer = this.buffer.slice(this.buffer.length - hold);
        break;
      }
      out += this.buffer.slice(0, open);
      this.buffer = this.buffer.slice(open);

      const close = this.buffer.indexOf('}}');
      if (close !== -1) {
        const token = this.buffer.slice(0, close + 2);
        this.buffer = this.buffer.slice(close + 2);
        out += resolveTaskRefs(token, this.known, this.surface);
        continue;
      }

      // Unterminated. Still plausibly a token? Keep holding; otherwise (too
      // long, newline, or end of stream) it was never a ref — let it through.
      const looksLikeRef = /^\{\{(?:t(?:a(?:s(?:k(?::[^\n}]*)?)?)?)?)?$/.test(this.buffer);
      if (!final && looksLikeRef && this.buffer.length < 240) break;
      out += this.buffer.slice(0, 2);
      this.buffer = this.buffer.slice(2);
    }
    if (out) this.emit(out);
  }
}

// The sentence gate splits on "|" (WhatsApp fragments). The pipe inside a task
// ref is structure, not a separator — mask it while segmenting.
const REF_PIPE_MASK = '\uE000';
const REF_LOOKS_OPEN_REGEX = /\{\{[^}]*$/;

function maskRefPipes(text: string): string {
  return text.replace(TASK_REF_REGEX, (m) => m.replace('|', REF_PIPE_MASK));
}

function unmaskRefPipes(text: string): string {
  return text.split(REF_PIPE_MASK).join('|');
}

function greeting(preferredName: string | undefined, locale: Locale): string {
  const name = withoutPlaceholderName((preferredName ?? '').trim(), locale);
  return name ? t(locale, 'agent.confirm.greeting', { name }) : t(locale, 'agent.confirm.greetingNoName');
}

/** One change phrase; `kind` lets callers branch without parsing the text. */
interface ChangePart {
  kind: 'schedule' | 'priority' | 'category' | 'title' | 'description' | 'recurrence' | 'reminders';
  /** Reminders only: how many are saved now (0 = removed). */
  count?: number;
  text: string;
}

function describeChanges(op: AgentOperation, locale: Locale): ChangePart[] {
  const changes = op.persisted ?? {};
  const parts: ChangePart[] = [];
  const has = (k: string) => Object.prototype.hasOwnProperty.call(changes, k);
  const c = (key: Parameters<typeof t>[1], vars?: Record<string, string | number>) => t(locale, key, vars);

  if (has('due_date') || has('time')) {
    const due = has('due_date') ? (changes.due_date as string | null) : undefined;
    const time = has('time') ? (changes.time as string | null) : undefined;
    let text: string | null = null;
    if (due === null && time === null) text = c('agent.confirm.changes.dueAndTimeRemoved');
    else if (due === null) text = c('agent.confirm.changes.dueRemoved');
    else if (due !== undefined) {
      const label =
        (changes.due_label as string | undefined) ?? formatDueDateLabel(due, time ?? null, locale);
      text = label ? c('agent.confirm.changes.dueWithLabel', { label }) : c('agent.confirm.changes.due');
    } else if (time === null) text = c('agent.confirm.changes.timeRemoved');
    else if (time !== undefined) {
      // pt-BR keeps the stored "HH:MM" as it always showed; en-US reads "3pm".
      const shown = locale === 'en-US' && time ? clockLabel(time, locale) : time;
      text = c('agent.confirm.changes.time', { time: shown });
    }
    if (text) parts.push({ kind: 'schedule', text });
  }
  if (has('priority')) {
    const p = changes.priority as string | null;
    parts.push({
      kind: 'priority',
      text: p
        ? c('agent.confirm.changes.priority', { priority: priorityLabel(p, locale) })
        : c('agent.confirm.changes.priorityRemoved'),
    });
  }
  if (has('category')) {
    const cat = changes.category as string | null;
    parts.push({
      kind: 'category',
      text: cat ? c('agent.confirm.changes.category', { category: cat }) : c('agent.confirm.changes.categoryRemoved'),
    });
  }
  if (has('title')) parts.push({ kind: 'title', text: c('agent.confirm.changes.title') });
  if (has('description')) {
    parts.push({
      kind: 'description',
      text:
        changes.description === null
          ? c('agent.confirm.changes.descriptionRemoved')
          : c('agent.confirm.changes.description'),
    });
  }
  if (has('recurrence_type')) {
    parts.push({
      kind: 'recurrence',
      text:
        changes.recurrence_type === 'none'
          ? c('agent.confirm.changes.recurrenceRemoved')
          : c('agent.confirm.changes.recurrence'),
    });
  } else if (has('recurrence_config') || has('recurrence_until')) {
    parts.push({ kind: 'recurrence', text: c('agent.confirm.changes.recurrence') });
  }
  if (has('reminders')) {
    const n = Number(
      changes.reminders_count ?? (Array.isArray(changes.reminders) ? changes.reminders.length : 0),
    );
    parts.push({
      kind: 'reminders',
      count: n,
      text: n === 0 ? c('agent.confirm.changes.remindersRemoved') : c('agent.confirm.changes.reminders', { count: n }),
    });
  }
  return parts;
}

const FAILURE_VERB_KEYS = new Set([
  'create_task',
  'update_task',
  'complete_task',
  'delete_task',
  'create_category',
  'update_category',
  'delete_category',
]);

function failureSentence(op: AgentOperation, surface: Surface, locale: Locale): string {
  const what = FAILURE_VERB_KEYS.has(op.tool)
    ? tDynamic(locale, `agent.confirm.failure.verbs.${op.tool}`, {
        title: quote(op.entity?.title, surface, locale),
      })
    : t(locale, 'agent.confirm.failure.verbs.default');
  const code = op.error?.code;

  if (code === 'not_found') {
    if (op.tool.endsWith('_task')) {
      const action = ['update_task', 'complete_task', 'delete_task'].includes(op.tool)
        ? tDynamic(locale, `agent.confirm.failure.actions.${op.tool}`)
        : t(locale, 'agent.confirm.failure.actions.default');
      return t(locale, 'agent.confirm.failure.notFoundTask', { action });
    }
    if (op.tool.endsWith('_category')) return t(locale, 'agent.confirm.failure.notFoundCategory');
    return t(locale, 'agent.confirm.failure.notFoundItem');
  }
  if (code === 'invalid_arguments') {
    const fields = (op.notes ?? [])
      .filter((n) => n.startsWith('invalid:'))
      .map((n) => fieldLabel(n.slice('invalid:'.length), locale));
    const unique = Array.from(new Set(fields));
    return unique.length
      ? t(locale, 'agent.confirm.failure.invalidFields', { what, fields: joinItems(unique, locale) })
      : t(locale, 'agent.confirm.failure.invalid', { what });
  }
  const detail = op.error?.message?.trim();
  return detail
    ? t(locale, 'agent.confirm.failure.withDetail', { what, detail: detail.replace(/\.$/, '') })
    : t(locale, 'agent.confirm.failure.plain', { what });
}

/** pt-BR: "prazo X, prioridade alta" (comma join, as always); en-US: Intl list. */
function joinChangeParts(parts: ChangePart[], locale: Locale): string {
  return joinItems(
    parts.map((p) => p.text),
    locale,
  );
}

// ---------------------------------------------------------------------------
// Confirmation builder
// ---------------------------------------------------------------------------

/**
 * Build the confirmation for a batch of operations (normally one run-loop
 * iteration). Returns null when there is nothing the user must be told.
 */
export interface ConfirmationOptions {
  /** First name for the web greeting ("Pronto, Doug!"). */
  preferredName?: string;
  /** Language of the confirmation (pt-BR when omitted). */
  locale?: Locale;
}

export function buildConfirmation(
  operations: AgentOperation[],
  profile: Pick<ChannelProfile, 'outputFormat'>,
  options: ConfirmationOptions = {},
): string | null {
  const surface: Surface = profile.outputFormat;
  const locale = resolveAgentLocale(options.locale);
  const ops = operations.filter(isUserVisibleWrite);
  if (ops.length === 0) return null;

  const ok = (tool: string) => ops.filter((o) => o.tool === tool && o.success);
  const created = ok('create_task').filter((o) => !o.duplicate);
  const duplicates = ok('create_task').filter((o) => o.duplicate);
  const updated = ok('update_task').filter((o) => !o.unchanged);
  const unchanged = ok('update_task').filter((o) => o.unchanged);
  const completed = ok('complete_task');
  const deleted = ok('delete_task');
  const failures = ops.filter((o) => !o.success);

  const lines: string[] = [];
  const q = (title: string | undefined) => quote(title, surface, locale);
  const changeText = (op: AgentOperation) => joinChangeParts(describeChanges(op, locale), locale);

  // ── Tasks: creation ────────────────────────────────────────────────────
  // WhatsApp has no task UI, so the backend echoes title + date. The web
  // renders the task as an inline mention (`{{task:id|title}}` → clickable
  // chip) and the fields live in the task itself, so the line is just
  // "Pronto, Doug! Criei <mention>." — the model keeps the human part.
  if (surface === 'plain') {
    if (created.length === 1) {
      const op = created[0];
      lines.push(t(locale, 'agent.confirm.createdPlain', { title: q(op.entity?.title) }));
      const dueLabel = op.persisted?.due_label as string | null | undefined;
      if (dueLabel) lines.push(dueLabel);
    } else if (created.length > 1) {
      lines.push(t(locale, 'agent.confirm.createdPlainMany', { count: created.length }));
      for (const op of created) {
        const dueLabel = op.persisted?.due_label as string | null | undefined;
        lines.push(`${q(op.entity?.title)}${dueLabel ? ` | ${dueLabel}` : ''}`);
      }
    }
  } else if (created.length === 1) {
    lines.push(
      t(locale, 'agent.confirm.createdWeb', {
        greeting: greeting(options.preferredName, locale),
        task: taskRef(created[0].entity, surface, locale),
      }),
    );
  } else if (created.length > 1) {
    lines.push(
      t(locale, 'agent.confirm.createdWebMany', {
        greeting: greeting(options.preferredName, locale),
        count: created.length,
        tasks: joinItems(
          created.map((op) => taskRef(op.entity, surface, locale)),
          locale,
        ),
      }),
    );
  }
  for (const op of duplicates) {
    lines.push(
      surface === 'plain'
        ? t(locale, 'agent.confirm.duplicatePlain', { title: q(op.entity?.title) })
        : t(locale, 'agent.confirm.duplicateWeb'),
    );
  }

  // ── Tasks: updates ─────────────────────────────────────────────────────
  if (updated.length === 1) {
    const op = updated[0];
    const parts = describeChanges(op, locale);
    if (surface === 'plain') {
      lines.push(
        parts.length
          ? t(locale, 'agent.confirm.updatedPlainWithChanges', {
              title: q(op.entity?.title),
              changes: joinChangeParts(parts, locale),
            })
          : t(locale, 'agent.confirm.updatedPlain', { title: q(op.entity?.title) }),
      );
    } else if (parts.length === 1 && parts[0].kind === 'reminders') {
      // A reminder is not visible on the task card the way a prazo is — say it.
      const n = parts[0].count ?? 0;
      lines.push(
        n === 0
          ? t(locale, 'agent.confirm.remindersRemovedWeb')
          : n === 1
            ? t(locale, 'agent.confirm.reminderSavedWeb')
            : t(locale, 'agent.confirm.remindersSavedWeb'),
      );
    } else {
      lines.push(t(locale, 'agent.confirm.updatedWeb'));
    }
  } else if (updated.length > 1) {
    if (surface === 'plain') {
      lines.push(t(locale, 'agent.confirm.updatedPlainMany', { count: updated.length }));
      for (const op of updated) {
        const changes = changeText(op);
        lines.push(`${q(op.entity?.title)}${changes ? `: ${changes}` : ''}`);
      }
    } else {
      // The web UI collapses multiple update cards into a count with no
      // titles — naming them here is the only way the user knows which ones.
      lines.push(
        t(locale, 'agent.confirm.updatedWebMany', {
          count: updated.length,
          titles: joinItems(
            updated.map((op) => q(op.entity?.title)),
            locale,
          ),
        }),
      );
    }
  }
  for (const op of unchanged) {
    lines.push(
      surface === 'plain'
        ? t(locale, 'agent.confirm.unchangedPlain', { title: q(op.entity?.title) })
        : t(locale, 'agent.confirm.unchangedWeb'),
    );
  }

  // ── Tasks: completion / deletion ───────────────────────────────────────
  const plainTitle = (op: AgentOperation) =>
    (op.entity?.title ?? t(locale, 'agent.confirm.taskFallback')).trim();
  if (completed.length > 0) {
    if (surface === 'plain') {
      for (const op of completed) lines.push(t(locale, 'agent.confirm.completedPlain', { title: plainTitle(op) }));
    } else {
      lines.push(t(locale, 'agent.confirm.completedWeb', { count: completed.length }));
    }
  }
  if (deleted.length > 0) {
    if (surface === 'plain') {
      for (const op of deleted) lines.push(t(locale, 'agent.confirm.deletedPlain', { title: plainTitle(op) }));
    } else {
      lines.push(t(locale, 'agent.confirm.deletedWeb', { count: deleted.length }));
    }
  }

  // ── Categories (web) ───────────────────────────────────────────────────
  for (const op of ops.filter((o) => o.success && WRITE_CATEGORY_TOOLS.has(o.tool))) {
    const name = op.entity?.title ? `"${op.entity.title}"` : '';
    if (op.tool === 'create_category') lines.push(t(locale, 'agent.confirm.categoryCreated', { name }).replace('  ', ' '));
    else if (op.tool === 'update_category') lines.push(t(locale, 'agent.confirm.categoryUpdated', { name }).replace('  ', ' '));
    else lines.push(t(locale, 'agent.confirm.categoryDeleted'));
  }

  // ── Notification settings (Resumo do dia / Planejamento semanal) ───────
  for (const op of ops.filter((o) => o.success && WRITE_SETTINGS_TOOLS.has(o.tool))) {
    lines.push(notificationSentence(op, locale));
  }

  // ── Failures — always last, always explicit ────────────────────────────
  for (const op of failures) lines.push(failureSentence(op, surface, locale));

  return lines.length ? lines.join('\n') : null;
}

// ---------------------------------------------------------------------------
// Model-text gate: drop confirmation claims, keep everything else
// ---------------------------------------------------------------------------

// JS `\b` is ASCII-only: `\bconcluí\b` never matches because "í" is not a
// word character. Word boundaries here are Unicode-aware lookarounds instead.
const NOT_LETTER_BEFORE = '(?<![\\p{L}\\p{N}])';
const NOT_LETTER_AFTER = '(?![\\p{L}\\p{N}])';
function words(alternatives: string, flags = 'iu'): RegExp {
  return new RegExp(`${NOT_LETTER_BEFORE}(?:${alternatives})${NOT_LETTER_AFTER}`, flags);
}

const COMPLETION_CLAIM_REGEX = words(
  'conclu[íi]|finalizei|exclu[íi]|deletei|removi|apaguei|reagendei|reprogramei',
);

// The legacy guardrail regexes use ASCII `\b`; re-declared here with Unicode
// boundaries so "criei"/"atualizei" followed by punctuation or accents match.
const CREATION_CLAIM_WORDS = words(
  '(?<!mensagem )(?<!msg )(?<!texto )(?<!recado )(?<!frase )(?:sugerida|sugeri|criada|criei|anotei|agendei|registrei)',
);
const UPDATE_CLAIM_WORDS = words(
  'atualizei|alterei|ajustei|corrigi|mudei|deixei|ficou com|ficou para|ficou pra|defini|marquei|coloquei|salvei|adicionei|tirei|limpei|zerei|desmarquei|adiei|antecipei|movi|troquei|editei|renomeei|priorizei',
);

// "a tarefa foi criada", "prazo definido", "lembrete configurado", ...
const STATE_CLAIM_REGEX = new RegExp(
  `${NOT_LETTER_BEFORE}(?:tarefa|tarefas|prazo|data|hor[áa]rio|prioridade|categoria|lembrete|lembretes|recorr[êe]ncia|descri[çc][ãa]o|t[íi]tulo|lista|isso|tudo)${NOT_LETTER_AFTER}[^.!?\\n]{0,50}${NOT_LETTER_BEFORE}(?:criad[ao]s?|atualizad[ao]s?|conclu[íi]d[ao]s?|exclu[íi]d[ao]s?|deletad[ao]s?|removid[ao]s?|salv[ao]s?|registrad[ao]s?|agendad[ao]s?|marcad[ao]s?|reagendad[ao]s?|alterad[ao]s?|ajustad[ao]s?|definid[ao]s?|configurad[ao]s?|adicionad[ao]s?|anotad[ao]s?|pront[ao]s?)${NOT_LETTER_AFTER}`,
  'iu',
);

// Passive/state restatements of a write with ANY subject: "a conta de luz foi
// concluída", "o dentista já está sem data", "isso ficou salvo".
const PASSIVE_CLAIM_REGEX = new RegExp(
  `${NOT_LETTER_BEFORE}(?:foi|foram|est[áa]|est[ãa]o|ficou|ficaram|j[áa]\\s+(?:foi|est[áa]|ficou))\\s+(?:criad|conclu[íi]d|finalizad|exclu[íi]d|deletad|removid|apagad|atualizad|salv|registrad|agendad|marcad|reagendad|alterad|ajustad|definid|configurad|adicionad|anotad)[ao]s?${NOT_LETTER_AFTER}`,
  'iu',
);

const ACK_ONLY_REGEX =
  /^\W*(feito|pronto|prontinho|salvo|beleza|perfeito|combinado|ok|okay|certo|anotado|registrado)\W*$/iu;

const ACK_PREFIX_REGEX =
  /^\W*(feito|pronto|prontinho|salvo|beleza|perfeito|combinado|ok|okay|certo)\s*[!.,…:]/iu;

// A sentence that negates a write ("não criei", "ainda não atualizei", "não
// foi encontrado", "nada foi alterado") is honesty, not a claim — kept. The
// negation must sit right before the claim verb: "deixei isso organizado pra
// não se perder" is a claim with an unrelated "não" in it.
const CLAIM_VERB_ALTERNATIVES =
  'conclu[íi]|finalizei|exclu[íi]|deletei|removi|apaguei|reagendei|reprogramei|criei|anotei|agendei|registrei|atualizei|alterei|ajustei|corrigi|mudei|deixei|defini|marquei|coloquei|salvei|adicionei|tirei|limpei|zerei|desmarquei|adiei|antecipei|movi|troquei|editei|renomeei|priorizei|consegui|foi|foram|est[áa]|est[ãa]o|ficou|ficaram|(?:criad|conclu[íi]d|finalizad|exclu[íi]d|deletad|removid|apagad|atualizad|salv|registrad|agendad|marcad|reagendad|alterad|ajustad|definid|configurad|adicionad|anotad|encontrad)[ao]s?';
const NEGATED_CLAIM_REGEX = new RegExp(
  `${NOT_LETTER_BEFORE}(?:n[ãa]o|nem|nunca|nenhum[a]?|nada|ainda)\\s+(?:\\S+\\s+){0,2}?(?:${CLAIM_VERB_ALTERNATIVES})${NOT_LETTER_AFTER}`,
  'iu',
);

// ── English lexicon ───────────────────────────────────────────────────────
// The gate recognises BOTH languages whatever the user's locale (the model can
// answer in either). Only English-only words are used here, so Portuguese
// sentences are judged exactly as before. Claims are first-person ("I added"),
// passive/state restatements ("the reminder is set") or bare acks ("Done!") —
// never a question or an offer about the future ("Want me to add it?").

// Past forms that only read as "I did it" ("I added", "I've updated").
const EN_PAST_CLAIM_VERBS =
  'created|added|scheduled|noted|logged|saved|updated|changed|moved|adjusted|rescheduled|renamed|cleared|removed|marked|edited|fixed|switched|bumped|pushed|completed|finished|deleted|checked\\s+off|turned\\s+(?:on|off)';
// Same spelling in the present ("Should I set a reminder?"): a claim only with
// "I've / I have / I just / I already".
const EN_AMBIGUOUS_CLAIM_VERBS = 'set(?:\\s+up)?|put';
const EN_CLAIM_VERBS = `${EN_PAST_CLAIM_VERBS}|${EN_AMBIGUOUS_CLAIM_VERBS}`;
// A sentence that opens with the bare verb ("Added it to your list.").
const EN_BARE_START_VERBS =
  'created|added|scheduled|saved|updated|rescheduled|completed|deleted|removed|moved|marked';

// "I added…", "I've updated…", "I just set…", "Added it to your list."
const EN_FIRST_PERSON_CLAIM_REGEX = new RegExp(
  `(?:${NOT_LETTER_BEFORE}i(?:[’']ve|\\s+have)?\\s+(?:just\\s+|also\\s+|already\\s+|now\\s+|gone\\s+ahead\\s+and\\s+)?(?:${EN_PAST_CLAIM_VERBS})${NOT_LETTER_AFTER}|${NOT_LETTER_BEFORE}i(?:[’']ve|\\s+have|\\s+just|\\s+already)\\s+(?:just\\s+|also\\s+|already\\s+)?(?:${EN_AMBIGUOUS_CLAIM_VERBS})${NOT_LETTER_AFTER}|^\\W*(?:${EN_BARE_START_VERBS})${NOT_LETTER_AFTER})`,
  'iu',
);

// "the task has been created", "the reminder is set", "it's on your list".
const EN_PASSIVE_CLAIM_REGEX = new RegExp(
  `${NOT_LETTER_BEFORE}(?:is|are|was|were|has\\s+been|have\\s+been|(?:it|that|this|everything)[’']s(?:\\s+been)?)\\s+(?:now\\s+|all\\s+)?(?:created|added|scheduled|set|saved|updated|changed|moved|rescheduled|completed|deleted|removed|marked(?:\\s+as)?\\s+(?:done|complete)|on\\s+your\\s+(?:list|radar))${NOT_LETTER_AFTER}`,
  'iu',
);

const EN_ACK_ONLY_REGEX =
  /^\W*(done|all\s+set|saved|got\s+it|perfect|noted|ok|okay|alright|all\s+right|sounds\s+good|you[’']re\s+all\s+set)\W*$/iu;

const EN_ACK_PREFIX_REGEX =
  /^\W*(done|all\s+set|saved|got\s+it|perfect|noted|ok|okay|alright|all\s+right|sounds\s+good|you[’']re\s+all\s+set)\s*[!.,…:]/iu;

// "I haven't changed anything", "I couldn't find that task", "nothing was saved".
const EN_NEGATED_CLAIM_REGEX = new RegExp(
  `${NOT_LETTER_BEFORE}(?:not|never|nothing|cannot|can[’']?t|won[’']t|(?:have|has|did|could|was|were|is|are|do|does)n[’']t)\\s+(?:\\S+\\s+){0,2}?(?:${EN_CLAIM_VERBS}|found|find|been|made|make|create|add|change|update|save|set)${NOT_LETTER_AFTER}`,
  'iu',
);

const CALENDAR_EMOJI_REGEX = /🗓️|🗓/u;

// A bare schedule line ("Segunda-feira, 14/09 às 14h00", "Amanhã às 9h") is
// the model echoing (or inventing) the due label the backend already printed.
// Dropped only when a write happened — as an answer to "quando é X?" it stays.
const DATE_LINE_REGEX =
  /^\W*(?:(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)(?:-feira)?|hoje|amanh[ãa]|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)(?:[,\s]+(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|de\s+\p{L}+))?(?:[,\s]+(?:[àa]s\s+)?\d{1,2}(?:h|:)\d{0,2})?\W*$/iu;

// English schedule lines: "Tue, Nov 4 at 3pm", "Tomorrow at 9am", "Nov 4", "11/04".
const EN_WEEKDAY = '(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\\.?';
const EN_MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const EN_DATE_LINE_REGEX = new RegExp(
  `^\\W*(?:(?:${EN_WEEKDAY}|today|tomorrow|tonight|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?|${EN_MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?)(?:[,\\s]+(?:${EN_MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?))?(?:,?\\s+\\d{4})?(?:[,\\s]+(?:at\\s+)?\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?)?)\\W*$`,
  'iu',
);

export interface ClaimGateContext {
  /** Whether any user-visible write ran in this turn so far. */
  hasWrites: () => boolean;
  /** Whether the backend emitted continuity questions in this turn. */
  hasPendingQuestions: () => boolean;
  /** Persisted strings (due labels, titles) whose echo by the model is redundant. */
  persistedEchoes: () => string[];
}

/** Gate context over a (growing) operations record — shared by stream and retry paths. */
export function gateContextFor(operations: AgentOperation[]): ClaimGateContext {
  return {
    hasWrites: () => operations.some(isUserVisibleWrite),
    hasPendingQuestions: () => operations.some((op) => Boolean(op.pendingQuestion)),
    persistedEchoes: () =>
      operations.flatMap((op) => {
        if (!isUserVisibleWrite(op) || !op.success) return [];
        const out: string[] = [];
        const label = op.persisted?.due_label;
        if (typeof label === 'string' && label.length > 0) out.push(label);
        const title = op.entity?.title?.trim();
        if (title && title.length >= 4) out.push(title);
        return out;
      }),
  };
}

// Time/date tokens and glue words that, together with an echoed value, make a
// fragment say nothing new ("alinhamento com o conselho fiscal às 14:00").
const ECHO_NOISE_REGEX =
  /\d{1,2}(?::\d{2}|h\d{0,2})|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|(?<![\p{L}\p{N}])(?:às|as|em|no|na|nos|nas|de|do|da|dos|das|o|a|os|as|para|pra|pro|com|e|ou|já|só|tarefa|prazo|hor[áa]rio|marcad[ao]|agendad[ao]|fica|ficou|está|esta)(?![\p{L}\p{N}])/giu;

// English glue words and 12-hour times ("for 3pm", "on the list at 9:30 am").
// Only words that are not Portuguese, so pt sentences are judged as before.
const EN_ECHO_NOISE_REGEX =
  /\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?|(?<![\p{L}\p{N}])(?:at|on|in|the|for|with|and|or|is|are|it|it[’']s|set|due|task|time|scheduled|now|all)(?![\p{L}\p{N}])/giu;

/** True when the sentence is essentially the echoed value plus time/glue words. */
function isBareEcho(sentence: string, echo: string): boolean {
  const lower = sentence.toLowerCase();
  const idx = lower.indexOf(echo.toLowerCase());
  if (idx === -1) return false;
  const residual = (lower.slice(0, idx) + ' ' + lower.slice(idx + echo.length))
    .replace(ECHO_NOISE_REGEX, ' ')
    .replace(EN_ECHO_NOISE_REGEX, ' ')
    .replace(/[^\p{L}]/gu, '');
  return residual.length < 8;
}

export function isClaimSentence(sentence: string, ctx: ClaimGateContext): boolean {
  const s = sentence.trim();
  if (!s) return false;
  if (CALENDAR_EMOJI_REGEX.test(s)) return true;
  if (NEGATED_CLAIM_REGEX.test(s) || EN_NEGATED_CLAIM_REGEX.test(s)) return false;

  if (ACK_ONLY_REGEX.test(s) || EN_ACK_ONLY_REGEX.test(s)) return true;
  if (
    CREATION_CLAIM_REGEX.test(s) ||
    UPDATE_CLAIM_REGEX.test(s) ||
    CREATION_CLAIM_WORDS.test(s) ||
    UPDATE_CLAIM_WORDS.test(s) ||
    COMPLETION_CLAIM_REGEX.test(s) ||
    STATE_CLAIM_REGEX.test(s) ||
    PASSIVE_CLAIM_REGEX.test(s) ||
    CREATION_CLAIM_REGEX_EN.test(s) ||
    UPDATE_CLAIM_REGEX_EN.test(s) ||
    EN_FIRST_PERSON_CLAIM_REGEX.test(s) ||
    EN_PASSIVE_CLAIM_REGEX.test(s)
  ) {
    return true;
  }
  if (ACK_PREFIX_REGEX.test(s) || EN_ACK_PREFIX_REGEX.test(s)) return true;

  if (ctx.hasWrites()) {
    if (DATE_LINE_REGEX.test(s) || EN_DATE_LINE_REGEX.test(s)) return true;
    // An echo of what was persisted (title, due label) is only dropped when
    // the fragment says nothing else — "Quer que eu te lembre do Dentista na
    // véspera?" mentions the title and stays.
    for (const echo of ctx.persistedEchoes()) {
      if (echo && isBareEcho(s, echo)) return true;
    }
  }
  return false;
}

// Imperative asks without a question mark ("me diz qual dia", "qual dia exato
// pra eu ajustar") — the model re-asking what the backend already asked.
const IMPERATIVE_ASK_REGEX = new RegExp(
  `${NOT_LETTER_BEFORE}(?:me\\s+(?:diz|diga|fala|conta|informa|passa|manda|mande|envia|avisa)|qual\\s+(?:o\\s+)?dia|que\\s+dia|quando\\s+(?:seria|fica|é)|falt(?:a|ou)\\s+(?:só\\s+|apenas\\s+)?(?:definir\\s+|combinar\\s+|saber\\s+)?(?:o\\s+)?dia|dia\\s+(?:exato|certo|certinho|espec[íi]fico))${NOT_LETTER_AFTER}`,
  'iu',
);

// English equivalents: "let me know which day", "tell me what time", "which day works".
const EN_IMPERATIVE_ASK_REGEX = new RegExp(
  `${NOT_LETTER_BEFORE}(?:(?:let\\s+me\\s+know|tell\\s+me|send\\s+me)\\s+(?:which|what|when)|which\\s+day|what\\s+day|when\\s+(?:would|works|is\\s+it|should|will)|(?:exact|specific)\\s+day)${NOT_LETTER_AFTER}`,
  'iu',
);

/** The model must not ask when the backend already decided the next question. */
export function isQuestionSentence(sentence: string): boolean {
  const s = sentence.trim();
  return /\?\W*$/.test(s) || IMPERATIVE_ASK_REGEX.test(s) || EN_IMPERATIVE_ASK_REGEX.test(s);
}

function shouldDrop(sentence: string, ctx: ClaimGateContext): boolean {
  // Judge the words the user reads, not the ref's id/markup.
  const plain = sentence.replace(TASK_REF_REGEX, (_m, _id: string, title: string) => title);
  if (isClaimSentence(plain, ctx)) return true;
  if (ctx.hasPendingQuestions() && isQuestionSentence(plain)) return true;
  return false;
}

/**
 * Split into [content, separator, content, separator, ...] so the original
 * whitespace/newlines can be reassembled around the sentences we keep. The
 * WhatsApp format joins fragments with " | ", so a pipe is a boundary too —
 * otherwise one claim would drag a whole line down (or a negation would
 * shield a whole line of claims).
 */
function segment(text: string): string[] {
  return text.split(/(\n+|(?<=[.!?…])\s+|\s*\|\s*)/);
}

export interface FilterResult {
  text: string;
  dropped: number;
}

export function filterModelText(text: string, ctx: ClaimGateContext): FilterResult {
  if (!text.trim()) return { text: '', dropped: 0 };
  const parts = segment(maskRefPipes(text));
  let out = '';
  let dropped = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const sentence = parts[i] ?? '';
    const sep = parts[i + 1] ?? '';
    if (!sentence.trim()) {
      out += sentence + sep;
      continue;
    }
    if (shouldDrop(unmaskRefPipes(sentence), ctx)) {
      dropped++;
      continue;
    }
    out += sentence + sep;
  }
  return { text: tidy(unmaskRefPipes(out)), dropped };
}

export function tidy(text: string): string {
  return (
    text
      // Pipes orphaned by a dropped neighbour fragment.
      .replace(/(?:\s*\|\s*){2,}/g, ' | ')
      .replace(/^[ \t]*\|[ \t]*/gm, '')
      .replace(/[ \t]*\|[ \t]*$/gm, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

/**
 * Streaming variant of `filterModelText`: buffers deltas until a sentence
 * boundary, then emits or drops whole sentences. `flush()` at the end of an
 * iteration processes the trailing partial sentence.
 */
export class SentenceGate {
  private buffer = '';
  public dropped = 0;

  constructor(
    private readonly ctx: ClaimGateContext,
    private readonly emit: (chunk: string) => void,
  ) {}

  push(delta: string): void {
    this.buffer += delta;
    // A task ref still being written ("{{task:abc|Pag") must not be cut at
    // its pipe: only look for boundaries before the open "{{".
    const masked = maskRefPipes(this.buffer);
    const openAt = masked.search(REF_LOOKS_OPEN_REGEX);
    const searchable = openAt === -1 ? masked : masked.slice(0, openAt);
    // Find the last completed sentence boundary in the buffer.
    const re = /(?:[.!?…]+\s+|\n+|\s*\|\s*)/g;
    let lastEnd = -1;
    let m: RegExpExecArray | null;
    while ((m = re.exec(searchable)) !== null) lastEnd = m.index + m[0].length;
    if (lastEnd === -1) return;
    const head = masked.slice(0, lastEnd);
    this.buffer = unmaskRefPipes(masked.slice(lastEnd));
    this.process(head);
  }

  flush(): void {
    if (!this.buffer) return;
    const tail = maskRefPipes(this.buffer);
    this.buffer = '';
    this.process(tail);
  }

  /** `chunk` arrives with ref pipes masked; the output is unmasked. */
  private process(chunk: string): void {
    const parts = segment(chunk);
    let out = '';
    for (let i = 0; i < parts.length; i += 2) {
      const sentence = parts[i] ?? '';
      const sep = parts[i + 1] ?? '';
      if (!sentence.trim()) {
        out += sentence + sep;
        continue;
      }
      if (shouldDrop(unmaskRefPipes(sentence), this.ctx)) {
        this.dropped++;
        continue;
      }
      out += sentence + sep;
    }
    if (out) this.emit(unmaskRefPipes(out));
  }
}

/** Honest fallback when the model only claimed things that did not happen. */
export const NOTHING_CHANGED_FALLBACK = t('pt-BR', 'agent.reply.nothingChanged');

export function nothingChangedFallback(locale: Locale = 'pt-BR'): string {
  return t(locale, 'agent.reply.nothingChanged');
}
