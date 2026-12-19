import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { getDatabase, initializeDatabase } from '../../database';
import { markdownToTiptapDoc } from '../../utils/markdownToTiptapDoc';
import * as taskRows from '../agent/core/tasks';
import { listTaskDescriptionVersions } from '../taskDescriptionVersionService';
import { createTask, listTasks, readTask, setTaskCompleted, updateTask } from './tasks';

describe('MCP task creation', () => {
  before(async () => {
    process.env.DATABASE_URL = 'sqlite::memory:';
    await initializeDatabase();
    for (const id of ['ana', 'bea']) {
      await getDatabase().run(
        "INSERT INTO users (id, name, email, password) VALUES (?, ?, ?, 'x')",
        [id, id, id + '@jarvi.test'],
      );
    }
  });

  after(async () => { await getDatabase().close(); });

  it('requires only a title and never invents a priority or a reminder', async () => {
    const task = await createTask('ana', { title: '  comprar pão  ' });
    assert.deepEqual(task, {
      id: task.id, title: 'Comprar pão', description: null, due_date: null, time: null,
      category: null, priority: null, completed: false, recurrence_type: 'none', reminder_created: false,
    });
  });

  it('rejects invalid inputs before writing instead of truncating or rolling dates forward', async () => {
    const title = 'Invalid input';
    for (const dueDate of ['2025-02-29', '2026-11-31', '0000-01-02', '20/03/2026']) {
      await assert.rejects(createTask('ana', { title, dueDate }), { key: 'errors.mcp.invalidDueDate' });
    }
    for (const time of ['24:00', '11:60', '2:00', '11:00:22', '12h']) {
      await assert.rejects(createTask('ana', { title, time }), { key: 'errors.mcp.invalidTime' });
    }
    await assert.rejects(createTask('ana', { title: '   ' }), { key: 'errors.mcp.titleRequired' });
    await assert.rejects(createTask('ana', { title: title.repeat(30) }), { key: 'errors.mcp.titleTooLong' });
    await assert.rejects(createTask('ana', { title, description: 'x'.repeat(8001) }), { key: 'errors.mcp.descriptionTooLong' });
    await assert.rejects(listTasks('ana', { dueTo: '2027-02-29' }), { key: 'errors.mcp.invalidDueDate' });
    assert.deepEqual(await listTasks('ana', { query: title }), []);
  });

  it('normalizes historical sentinel values, including when matching an open task', async () => {
    const task = await createTask('ana', { title: 'Legado', description: 'NULL' });
    await getDatabase().run("UPDATE tasks SET time = 'NULL' WHERE id = ?", [task.id]);
    assert.equal((await readTask('ana', task.id)).time, null);
    assert.equal((await listTasks('ana', { query: 'Legado' }))[0].time, null);
    await assert.rejects(createTask('ana', { title: 'LEGADO' }), { key: 'errors.mcp.pendingDuplicate' });
    const updated = await updateTask('ana', task.id, { priority: 'high' });
    assert.equal(updated.description, 'NULL');
    assert.equal((await getDatabase().get('SELECT time FROM tasks WHERE id = ?', [task.id])).time, null);
  });

  it('keeps schedule on omission or placeholder, clears on JSON null and rejects invalid edits atomically', async () => {
    const task = await createTask('ana', { title: 'Consulta', dueDate: '2028-02-29', time: '00:00' });
    const unchanged = await updateTask('ana', task.id, { time: '  NULL ', dueDate: '' });
    assert.equal(unchanged.time, '00:00');
    assert.equal(unchanged.due_date, '2028-02-29');
    await assert.rejects(updateTask('ana', task.id, { title: 'Falhou', time: '24:10' }), { key: 'errors.mcp.invalidTime' });
    assert.equal((await readTask('ana', task.id)).title, 'Consulta');
    const cleared = await updateTask('ana', task.id, { time: null, dueDate: null });
    assert.equal(cleared.time, null);
    assert.equal(cleared.due_date, null);
  });

  it('asks before dropping an unknown category and resolves an existing name', async () => {
    const input = { title: 'Enviar recibo', category: ' trabalho ' };
    await assert.rejects(createTask('bea', input), { key: 'errors.mcp.noCategories' });
    await getDatabase().run("INSERT INTO categories (id,user_id,name) VALUES ('c1','bea','Trabalho')");
    await assert.rejects(createTask('bea', { ...input, category: 'Casa' }), { key: 'errors.mcp.categoryNotFound' });
    assert.equal((await createTask('bea', input)).category, 'Trabalho');
    await createTask('bea', { title: input.title });
  });

  it('retains omitted fields, full dates and concurrent edits, clearing only JSON null', async () => {
    const task = await createTask('ana', { title: 'Fatura', description: 'Plano anual', priority: 'high' });
    const db = getDatabase();
    const due = '2028-04-07T14:00:00.000Z';
    await db.run("UPDATE tasks SET category = 'Casa', due_date = ? WHERE id = ?", [due, task.id]);
    await Promise.all([
      updateTask('ana', task.id, { title: 'Fatura mensal', category: ' ', description: '' }),
      updateTask('ana', task.id, { priority: 'low' }),
    ]);
    const edited = await readTask('ana', task.id);
    assert.equal(edited.title, 'Fatura mensal');
    assert.equal(edited.description, 'Plano anual');
    assert.equal(edited.priority, 'low');
    assert.equal(edited.category, 'Casa');
    assert.equal((await db.get('SELECT due_date FROM tasks WHERE id = ?', [task.id])).due_date, due);
    await createTask('ana', { title: 'Fatura seguinte', dueDate: '2028-04-08' });
    const day = await listTasks('ana', { dueFrom: '2028-04-07', dueTo: '2028-04-07' });
    assert.deepEqual(day.map((row) => row.id), [task.id]);
    const cleared = await updateTask('ana', task.id, { priority: null, category: null, description: null });
    assert.equal(cleared.priority, null);
    assert.equal(cleared.category, null);
    assert.equal(cleared.description, null);
  });

  it('returns readable text and preserves attachments across description edits and clears', async () => {
    const task = await createTask('ana', { title: 'Orçamento' });
    const files = [{ name: 'recibo', previewData: 'data:image/png;base64,YWJj' }];
    const original = JSON.stringify({ ...markdownToTiptapDoc('Custo **total**'), _attachments: files });
    const db = getDatabase();
    await db.run('UPDATE tasks SET description = ? WHERE id = ?', [original, task.id]);
    assert.equal((await readTask('ana', task.id)).description, 'Custo **total**');
    assert.equal((await listTasks('ana', { query: 'Custo' }))[0].description, 'Custo **total**');
    for (const description of ['Valor revisado', null]) {
      const edited = await updateTask('ana', task.id, { description });
      assert.equal(edited.description, description);
      const row = await db.get('SELECT description FROM tasks WHERE id = ?', [task.id]);
      assert.deepEqual(JSON.parse(row.description)._attachments, files);
    }
    const versions = await listTaskDescriptionVersions(task.id, 'ana');
    assert.equal(versions?.length, 2);
    assert.ok(!JSON.stringify(versions).includes('base64'));
  });

  it('refuses a stale edit without changing task fields or adding a version', async (t) => {
    const task = await createTask('ana', { title: 'Relatório', description: 'Rascunho' });
    const read = taskRows.getTaskById;
    t.mock.method(taskRows, 'getTaskById', async (id: string, userId: string) => {
      const row = await read(id, userId);
      await getDatabase().run("UPDATE tasks SET description = 'Do editor' WHERE id = ?", [id]);
      return row;
    }, { times: 1 });
    await assert.rejects(updateTask('ana', task.id, { priority: 'high', description: 'Do chat' }), {
      key: 'errors.mcp.taskConflict',
    });
    const saved = await readTask('ana', task.id);
    assert.equal(saved.description, 'Do editor');
    assert.equal(saved.priority, null);
    assert.deepEqual(await listTaskDescriptionVersions(task.id, 'ana'), []);
  });

  it('rolls back all task changes if version history cannot be saved', async () => {
    const task = await createTask('ana', { title: 'Revisão', description: 'Original' });
    const db = getDatabase();
    await db.exec(`CREATE TRIGGER fail_version BEFORE INSERT ON task_description_versions BEGIN
      SELECT RAISE(ABORT, 'snapshot failed');
    END`);
    try {
      await assert.rejects(updateTask('ana', task.id, { priority: 'high', description: 'Novo' }), /snapshot failed/);
      const saved = await readTask('ana', task.id);
      assert.equal(saved.description, 'Original');
      assert.equal(saved.priority, null);
      assert.deepEqual(await listTaskDescriptionVersions(task.id, 'ana'), []);
    } finally {
      await db.exec('DROP TRIGGER fail_version');
    }
  });

  it('resolves relative days in the account timezone and language on create and update', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2028-04-07T18:00:00Z') });
    await getDatabase().run(`INSERT INTO users (id, name, email, password, timezone, locale)
      VALUES ('tokyo', 'Sam', 'sam@jarvi.test', 'x', 'Asia/Tokyo', 'en-US')`);
    const task = await createTask('tokyo', { title: 'Call', description: 'Call today' });
    assert.equal(task.description, 'Call on 04/08/2028');
    const updated = await updateTask('tokyo', task.id, { description: 'Call tomorrow' });
    assert.equal(updated.description, 'Call on 04/09/2028');
  });

  it('never exposes or replaces a damaged description with attachment data', async () => {
    const task = await createTask('ana', { title: 'Arquivo' });
    const broken = '{"type":"doc","content":[],"_attachments":[{"previewData":"private"';
    await getDatabase().run('UPDATE tasks SET description = ? WHERE id = ?', [broken, task.id]);
    assert.equal((await readTask('ana', task.id)).description, null);
    await assert.rejects(updateTask('ana', task.id, { description: 'Novo' }), { key: 'errors.mcp.taskInlineMedia' });
    const row = await getDatabase().get('SELECT description FROM tasks WHERE id = ?', [task.id]);
    assert.equal(row.description, broken);
  });

  it('never returns or erases files embedded directly in editor nodes', async () => {
    const task = await createTask('ana', { title: 'Recibos' });
    const data = 'data:image/png;base64,YWJj';
    for (const node of [
      { type: 'image', attrs: { src: data } },
      { type: 'text', text: 'Arquivo', marks: [{ type: 'link', attrs: { href: data } }] },
    ]) {
      const doc = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [node] }] });
      await getDatabase().run('UPDATE tasks SET description = ? WHERE id = ?', [doc, task.id]);
      const edited = await updateTask('ana', task.id, { priority: 'high' });
      assert.ok(!JSON.stringify(edited).includes('base64'));
      await assert.rejects(updateTask('ana', task.id, { description: null }), { key: 'errors.mcp.taskInlineMedia' });
      const row = await getDatabase().get('SELECT description FROM tasks WHERE id = ?', [task.id]);
      assert.equal(row.description, doc);
    }
  });

  it('matches Portuguese titles regardless of case or Unicode composition', async () => {
    await createTask('ana', { title: 'Enviar a proposta à direção' });
    for (const title of ['ENVIAR A PROPOSTA À DIREÇÃO', 'Enviar a proposta à direção'.normalize('NFD')]) {
      await assert.rejects(createTask('ana', { title }), { key: 'errors.mcp.pendingDuplicate' });
    }
    await createTask('ana', { title: 'Enviar a proposta a direcao' });
  });

  it('only guards matching pending tasks in this account, even on a concurrent retry', async () => {
    const input = { title: 'Revisar', dueDate: '2028-03-01', time: '23:59' };
    const results = await Promise.allSettled([createTask('ana', input), createTask('ana', input)]);
    const saved = results.filter((result) => result.status === 'fulfilled');
    assert.equal(saved.length, 1);
    assert.equal(results.find((result) => result.status === 'rejected')?.reason.key, 'errors.mcp.pendingDuplicate');
    await createTask('bea', input);
    await createTask('ana', { ...input, dueDate: '2028-03-02' });
    await createTask('ana', { ...input, time: '22:15' });
    await setTaskCompleted('ana', saved[0].value.id, true);
    await createTask('ana', input);
    await createTask('ana', { ...input, allowDuplicate: true });
    assert.equal((await listTasks('ana', { query: input.title })).length, 4);
  });
});
