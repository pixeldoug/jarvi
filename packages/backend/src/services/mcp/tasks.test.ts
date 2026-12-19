import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { getDatabase, initializeDatabase } from '../../database';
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
