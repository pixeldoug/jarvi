import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { getDatabase, initializeDatabase } from '../../database';
import { markdownToTiptapDoc } from '../../utils/markdownToTiptapDoc';
import { createNote, readNote } from './notes';
import { tasksFromNote } from './noteSteps';
import { createTask, listTasks } from './tasks';

const locale = 'pt-BR';
const user = 'ana';
async function withSteps(count = 2) {
  const note = await createNote(user, { title: 'Orçamento' }, locale);
  const doc = markdownToTiptapDoc(Array.from({ length: count }, (_, i) => '- [ ] Revisar item ' + i).join('\n'));
  doc.content[0].content!.forEach((step, i) => {
    step.attrs = { ...step.attrs, stepId: 'step-test-' + i };
  });
  await getDatabase().run('UPDATE notes SET summary = ? WHERE id = ?', [JSON.stringify(doc), note.id]);
  return note.id;
}

describe('MCP tasks from private note steps', () => {
  before(async () => {
    process.env.DATABASE_URL = 'sqlite::memory:';
    await initializeDatabase();
    for (const id of [user, 'bia']) {
      await getDatabase().run(
        "INSERT INTO users (id, name, email, password, subscription_status) VALUES (?, ?, ?, 'x', 'active')",
        [id, id, id + '@jarvi.test'],
      );
    }
  });

  after(async () => { await getDatabase().close(); });

  it('uses stored wording, links the chosen task and handles retries without extra tasks', async () => {
    const id = await withSteps();
    const task = await createTask(user, { title: 'Revisar item 1' });
    const selected = [{ step_id: 'step-test-0' }, { step_id: 'step-test-1', link_task_id: task.id }];
    const result = await tasksFromNote(user, id, selected, locale);
    assert.deepEqual(result.tasks.map((item) => item.status), ['created', 'linked']);
    assert.equal(result.tasks[0].title, 'Revisar item 0');
    assert.equal(result.tasks[1].id, task.id);
    assert.equal(result.reminder_created, false);
    const again = await tasksFromNote(user, id, selected, locale);
    assert.deepEqual(again.tasks.map((item) => item.status), ['existing', 'existing']);
    assert.equal((await listTasks(user, {})).length, 2);
  });

  it('rejects invalid selections before writing and refuses foreign or shared notes', async () => {
    const id = await withSteps();
    const step = { step_id: 'step-test-0' };
    const count = async () => (await listTasks(user, {})).length;
    const before = await count();
    for (const invalid of [[], [step, step], [step, { step_id: 'unknown-step' }]]) {
      await assert.rejects(tasksFromNote(user, id, invalid, locale), { key: 'errors.mcp.noteStepsInvalid' });
    }
    await assert.rejects(tasksFromNote('bia', id, [step], locale), { key: 'errors.mcp.noteNotFound' });
    await getDatabase().run(
      "INSERT INTO note_shares(id, note_id, owner_id, shared_with_user_id) VALUES ('share', ?, 'ana', 'bia')", [id],
    );
    await assert.rejects(tasksFromNote(user, id, [step], locale), { key: 'errors.mcp.noteNotFound' });
    assert.equal(await count(), before);
  });

  it('paginates steps independently of the Markdown and accepts a later selection', async () => {
    const id = await withSteps(31);
    const page = await readNote(user, id, 0, locale);
    assert.equal(page.next_steps_offset, 30);
    const next = await readNote(user, id, 0, locale, page.next_steps_offset);
    assert.equal(next.next_steps.length, 1);
    assert.equal(next.next_steps_offset, null);
    const result = await tasksFromNote(user, id, [{ step_id: next.next_steps[0].step_id }], locale);
    assert.equal(result.tasks[0].title, 'Revisar item 30');
  });

  it('hides old links to a former collaborator’s tasks after sharing ends', async () => {
    const id = await withSteps();
    const task = await createTask('bia', { title: 'Confidencial' });
    await getDatabase().run(
      `INSERT INTO note_step_tasks (note_id, step_id, task_id, user_id, step_text)
       VALUES (?, 'step-test-0', ?, 'bia', 'Texto antigo')`, [id, task.id],
    );
    const result = await tasksFromNote(user, id, [{ step_id: 'step-test-0' }], locale);
    assert.deepEqual(result.tasks, [{
      step_id: 'step-test-0', status: 'stale', id: null,
      title: null, due_date: null, time: null, category: null,
    }]);
  });

  it('serializes repeated concurrent submissions in one batch with all links visible', async () => {
    const id = await withSteps();
    const selection = [{ step_id: 'step-test-0' }, { step_id: 'step-test-1' }];
    const replies = await Promise.all([
      tasksFromNote(user, id, selection, locale),
      tasksFromNote(user, id, [...selection].reverse(), locale),
    ]);
    const tasks = replies.flatMap((reply) => reply.tasks);
    assert.deepEqual(tasks.map((task) => task.status).sort(), ['created', 'created', 'existing', 'existing']);
    for (const step of selection) {
      const ids = tasks.filter((task) => task.step_id === step.step_id).map((task) => task.id);
      assert.ok(ids[0]);
      assert.equal(ids[0], ids[1]);
    }
    assert.equal((await getDatabase().get('SELECT COUNT(*) AS n FROM tasks WHERE source_note_id = ?', [id])).n, 2);
  });

  it('rolls back the whole batch, including links and wordings, when a later insert fails', async () => {
    const id = await withSteps(3);
    const db = getDatabase();
    const link = await createTask(user, { title: 'Tarefa a vincular' });
    const selection = [
      { step_id: 'step-test-0', link_task_id: link.id },
      { step_id: 'step-test-1' },
      { step_id: 'step-test-2' },
    ];
    const summary = async () => (await db.get('SELECT summary FROM notes WHERE id = ?', [id])).summary;
    const original = await summary();
    await db.exec(`CREATE TRIGGER reject_last BEFORE INSERT ON tasks WHEN NEW.title = 'Revisar item 2'
      BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
    try {
      await assert.rejects(tasksFromNote(user, id, selection, locale), /simulated failure/);
    } finally {
      await db.exec('DROP TRIGGER reject_last');
    }
    assert.equal(await summary(), original);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM tasks WHERE source_note_id = ?', [id])).n, 0);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM note_step_tasks WHERE note_id = ?', [id])).n, 0);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM note_step_wordings WHERE note_id = ?', [id])).n, 0);
    const retried = await tasksFromNote(user, id, selection, locale);
    assert.deepEqual(retried.tasks.map((task) => task.status), ['linked', 'created', 'created']);
  });

  it('refuses ambiguous step ids, invalid plans or reusing one link twice without writing', async () => {
    const id = await withSteps();
    const db = getDatabase();
    const doc = JSON.parse((await db.get('SELECT summary FROM notes WHERE id = ?', [id])).summary);
    const save = () => db.run('UPDATE notes SET summary = ? WHERE id = ?', [JSON.stringify(doc), id]);
    const selection = [{ step_id: 'step-test-0' }, { step_id: 'step-test-1' }];
    const task = await createTask(user, { title: 'Mesmo vínculo' });
    await assert.rejects(tasksFromNote(user, id, selection.map((step) => ({ ...step, link_task_id: task.id })), locale),
      { key: 'errors.mcp.noteStepsInvalid' });
    const attrs = doc.content[0].content[1].attrs;
    attrs.stepId = 'step-test-0';
    await save();
    await assert.rejects(tasksFromNote(user, id, selection.slice(0, 1), locale), { key: 'errors.mcp.noteStepsInvalid' });
    attrs.stepId = 'step-test-1';
    attrs.dueDate = '2027-02-29';
    await save();
    await assert.rejects(tasksFromNote(user, id, selection, locale), { key: 'errors.mcp.invalidDueDate' });
    attrs.dueDate = '2028-02-29';
    attrs.time = '26:11';
    await save();
    await assert.rejects(tasksFromNote(user, id, selection, locale), { key: 'errors.mcp.invalidTime' });
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM note_step_tasks WHERE note_id = ?', [id])).n, 0);
    attrs.time = '09:15';
    await save();
    const reply = await tasksFromNote(user, id, selection, locale);
    assert.equal(reply.tasks[1].due_date, '2028-02-29');
    assert.equal(reply.tasks[1].time, '09:15');
  });

  it('never links another account’s task', async () => {
    const id = await withSteps();
    const foreign = await createTask('bia', { title: 'Texto privado' });
    const result = await tasksFromNote(user, id, [{ step_id: 'step-test-0', link_task_id: foreign.id }], locale);
    assert.equal(result.tasks[0].status, 'stale');
    assert.equal(result.tasks[0].id, null);
    assert.doesNotMatch(JSON.stringify(result), /Texto privado/);
  });
});
