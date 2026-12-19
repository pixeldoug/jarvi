import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { MCP_SCOPE, MCP_NOTES_SCOPE } from './crypto';
import * as notes from './notes';
import { tasksFromNote } from './noteSteps';
import { NOTE_TASKS_MAX_ITEMS } from '../noteService';
import {
  createTask,
  listCategories,
  listTasks,
  McpTaskError,
  readTask,
  removeTask,
  setTaskCompleted,
  updateTask,
} from './tasks';
import { DEFAULT_LOCALE, normalizeLocale, t, type Locale } from '../../i18n';

const hits = new Map<string, { reset: number; count: number }>();

export function allowMcpCall(userId: string): boolean {
  const now = Date.now();
  const current = hits.get(userId);
  if (!current || current.reset < now) {
    hits.set(userId, { reset: now + 60_000, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= 120;
}

function textResult(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

/** Tool error in the person's language (`locale` from the request, see mcpRoutes). */
function errorResult(error: unknown, locale: Locale) {
  const message = error instanceof McpTaskError
    ? error.describe(locale)
    : t(locale, 'errors.mcp.actionFailed');
  if (!(error instanceof McpTaskError)) console.error('MCP tool failed', error);
  return { content: [{ type: 'text' as const, text: message }], isError: true as const };
}

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const additive = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

// ChatGPT uses this metadata to request authorization. Registration below
// still enforces the scopes of the credential on every request.
const taskMeta = { securitySchemes: [{ type: 'oauth2', scopes: [MCP_SCOPE] }] };
const noteMeta = { securitySchemes: [{ type: 'oauth2', scopes: [MCP_SCOPE, MCP_NOTES_SCOPE] }] };

function jarviServer(userId: string, locale: Locale, scopes: string[]): McpServer {
  const server = new McpServer({ name: 'jarvi', version: '1.1.0' });

  server.registerTool(
    'list_tasks',
    {
      title: t(locale, 'common.mcp.listTasks'),
      description: t(locale, 'common.mcp.listTasksHelp'),
      inputSchema: z.strictObject({
        query: z.string().optional().describe(t(locale, 'common.mcp.query')),
        category: z.string().optional(),
        priority: z.enum(['low', 'medium', 'high']).optional(),
        due_from: z.string().optional().describe(t(locale, 'common.mcp.dueFrom')),
        due_to: z.string().optional().describe(t(locale, 'common.mcp.dueTo')),
        include_completed: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      _meta: taskMeta,
      annotations: readOnly,
    },
    async (args) => {
      try {
        return textResult(await listTasks(userId, {
          query: args.query,
          category: args.category,
          priority: args.priority,
          dueFrom: args.due_from,
          dueTo: args.due_to,
          includeCompleted: args.include_completed,
          limit: args.limit,
        }));
      } catch (error) {
        return errorResult(error, locale);
      }
    },
  );

  server.registerTool(
    'get_task',
    {
      title: t(locale, 'common.mcp.readTask'),
      description: t(locale, 'common.mcp.readTaskHelp'),
      inputSchema: z.strictObject({ task_id: z.string() }),
      _meta: taskMeta,
      annotations: readOnly,
    },
    async ({ task_id }) => {
      try {
        return textResult(await readTask(userId, task_id));
      } catch (error) {
        return errorResult(error, locale);
      }
    },
  );

  server.registerTool(
    'list_categories',
    {
      title: t(locale, 'common.mcp.listCategories'),
      description: t(locale, 'common.mcp.listCategoriesHelp'),
      inputSchema: z.strictObject({}),
      _meta: taskMeta,
      annotations: readOnly,
    },
    async () => {
      try {
        return textResult(await listCategories(userId));
      } catch (error) {
        return errorResult(error, locale);
      }
    },
  );

  server.registerTool(
    'create_task',
    {
      title: t(locale, 'common.mcp.createTask'),
      description: t(locale, 'common.mcp.createTaskHelp'),
      inputSchema: z.strictObject({
        title: z.string(),
        description: z.string().nullish(),
        priority: z.enum(['low', 'medium', 'high']).nullish(),
        due_date: z.string().nullish().describe('YYYY-MM-DD'),
        time: z.string().nullish().describe('HH:MM'),
        category: z.string().nullish(),
        allow_duplicate: z.boolean().optional().describe(t(locale, 'common.mcp.duplicateHelp')),
      }),
      _meta: taskMeta,
      annotations: additive,
    },
    async (args) => {
      try {
        return textResult(await createTask(userId, {
          allowDuplicate: args.allow_duplicate,
          title: args.title,
          description: args.description,
          priority: args.priority,
          dueDate: args.due_date,
          time: args.time,
          category: args.category,
        }));
      } catch (error) {
        return errorResult(error, locale);
      }
    },
  );

  server.registerTool(
    'update_task',
    {
      title: t(locale, 'common.mcp.updateTask'),
      description: t(locale, 'common.mcp.updateTaskHelp'),
      inputSchema: z.strictObject({
        task_id: z.string(),
        title: z.string().optional(),
        description: z.string().nullable().optional(),
        priority: z.enum(['low', 'medium', 'high']).nullable().optional(),
        due_date: z.string().nullish().describe('YYYY-MM-DD'),
        time: z.string().nullish().describe('HH:MM'),
        category: z.string().nullable().optional(),
      }),
      _meta: taskMeta,
      annotations: destructive,
    },
    async (args) => {
      try {
        return textResult(await updateTask(userId, args.task_id, {
          title: args.title,
          description: args.description,
          priority: args.priority,
          dueDate: args.due_date,
          time: args.time,
          category: args.category,
        }));
      } catch (error) {
        return errorResult(error, locale);
      }
    },
  );

  server.registerTool(
    'complete_task',
    {
      title: t(locale, 'common.mcp.completeTask'),
      description: t(locale, 'common.mcp.completeTaskHelp'),
      inputSchema: z.strictObject({ task_id: z.string() }),
      _meta: taskMeta,
      annotations: additive,
    },
    async ({ task_id }) => {
      try {
        return textResult(await setTaskCompleted(userId, task_id, true));
      } catch (error) {
        return errorResult(error, locale);
      }
    },
  );

  server.registerTool(
    'reopen_task',
    {
      title: t(locale, 'common.mcp.reopenTask'),
      description: t(locale, 'common.mcp.reopenTaskHelp'),
      inputSchema: z.strictObject({ task_id: z.string() }),
      _meta: taskMeta,
      annotations: additive,
    },
    async ({ task_id }) => {
      try {
        return textResult(await setTaskCompleted(userId, task_id, false));
      } catch (error) {
        return errorResult(error, locale);
      }
    },
  );

  server.registerTool(
    'delete_task',
    {
      title: t(locale, 'common.mcp.deleteTask'),
      description: t(locale, 'common.mcp.deleteTaskHelp'),
      inputSchema: z.strictObject({ task_id: z.string() }),
      _meta: taskMeta,
      annotations: destructive,
    },
    async ({ task_id }) => {
      try {
        return textResult(await removeTask(userId, task_id));
      } catch (error) {
        return errorResult(error, locale);
      }
    },
  );

  // Registration is per authenticated request. A tasks-only token cannot
  // discover or invoke a notes tool, even by calling its name directly.
  if (scopes.includes(MCP_NOTES_SCOPE)) registerNoteTools(server, userId, locale);
  return server;
}

function registerNoteTools(server: McpServer, userId: string, locale: Locale) {
  const id = z.string().trim().min(1);
  const offset = z.number().int().nonnegative().optional();
  const run = async (action: () => Promise<unknown>) => {
    try {
      return textResult(await action());
    } catch (error) {
      return errorResult(error, locale);
    }
  };

  server.registerTool('list_notes', {
    title: t(locale, 'common.mcp.listNotes'),
    description: t(locale, 'common.mcp.listNotesHelp'),
    inputSchema: z.strictObject({
      query: z.string().optional(),
      limit: z.number().int().min(1).max(50).optional(),
      offset,
    }),
    _meta: noteMeta,
    annotations: readOnly,
  }, (args) => run(() => notes.listNotes(userId, args, locale)));

  server.registerTool('get_note', {
    title: t(locale, 'common.mcp.readNote'),
    description: t(locale, 'common.mcp.readNoteHelp'),
    inputSchema: z.strictObject({ note_id: id, offset, steps_offset: offset }),
    _meta: noteMeta,
    annotations: readOnly,
  }, (args) => run(() => notes.readNote(userId, args.note_id, args.offset ?? 0, locale, args.steps_offset)));

  server.registerTool('create_note', {
    title: t(locale, 'common.mcp.createNote'),
    description: t(locale, 'common.mcp.createNoteHelp'),
    inputSchema: z.strictObject({ title: z.string().optional(), content: z.string().optional() }),
    _meta: noteMeta,
    annotations: additive,
  }, (args) => run(() => notes.createNote(userId, args, locale)));

  server.registerTool('update_note', {
    title: t(locale, 'common.mcp.updateNote'),
    description: t(locale, 'common.mcp.updateNoteHelp'),
    inputSchema: z.strictObject({
      note_id: id,
      expected_updated_at: id,
      title: z.string().optional(),
      append: z.string().optional(),
      replace: z.strictObject({ from: z.string(), to: z.string() }).optional(),
    }),
    _meta: noteMeta,
    annotations: destructive,
  }, ({ note_id, ...patch }) => run(() => notes.updateNote(userId, note_id, patch, locale)));

  server.registerTool('pin_note', {
    title: t(locale, 'common.mcp.pinNote'),
    description: t(locale, 'common.mcp.pinNoteHelp'),
    inputSchema: z.strictObject({ note_id: id, pinned: z.boolean() }),
    _meta: noteMeta,
    annotations: { ...additive, idempotentHint: true },
  }, ({ note_id, pinned }) => run(() => notes.pinNote(userId, note_id, pinned)));

  server.registerTool('list_note_versions', {
    title: t(locale, 'common.mcp.listVersions'),
    description: t(locale, 'common.mcp.listVersionsHelp'),
    inputSchema: z.strictObject({ note_id: id }),
    _meta: noteMeta,
    annotations: readOnly,
  }, ({ note_id }) => run(() => notes.listNoteVersions(userId, note_id)));

  server.registerTool('get_note_version', {
    title: t(locale, 'common.mcp.readVersion'),
    description: t(locale, 'common.mcp.readVersionHelp'),
    inputSchema: z.strictObject({ note_id: id, version_id: id, offset }),
    _meta: noteMeta,
    annotations: readOnly,
  }, (args) => run(() => notes.readNoteVersion(userId, args.note_id, args.version_id, args.offset ?? 0, locale)));

  server.registerTool('restore_note_version', {
    title: t(locale, 'common.mcp.restoreVersion'),
    description: t(locale, 'common.mcp.restoreVersionHelp'),
    inputSchema: z.strictObject({ note_id: id, version_id: id, expected_updated_at: id }),
    _meta: noteMeta,
    annotations: destructive,
  }, (args) => run(() => notes.restoreNoteVersion(userId, args.note_id, args.version_id, args.expected_updated_at)));

  server.registerTool('create_tasks_from_note', {
    title: t(locale, 'common.mcp.steps'),
    description: t(locale, 'common.mcp.stepsHelp'),
    inputSchema: z.strictObject({
      note_id: id,
      steps: z.array(z.strictObject({ step_id: id, link_task_id: id.optional() })).min(1).max(NOTE_TASKS_MAX_ITEMS),
    }),
    _meta: noteMeta,
    annotations: additive,
  }, ({ note_id, steps }) => run(() => tasksFromNote(userId, note_id, steps, locale)));
}

const mcpHandler = createMcpHandler((ctx) => {
  const userId = ctx.authInfo?.extra?.userId;
  if (typeof userId !== 'string' || !userId) {
    throw new Error('MCP request missing principal');
  }
  // Set by mcpRoutes from X-Jarvi-Locale / users.locale / Accept-Language.
  const locale = normalizeLocale(ctx.authInfo?.extra?.locale) ?? DEFAULT_LOCALE;
  return jarviServer(userId, locale, ctx.authInfo?.scopes ?? []);
});

export const handleMcpRequest = toNodeHandler(mcpHandler, {
  onerror: (error) => console.error('MCP handler failed', error),
});
