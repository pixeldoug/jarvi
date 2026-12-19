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

  it('never links another account’s task', async () => {
    const id = await withSteps();
    const foreign = await createTask('bia', { title: 'Texto privado' });
    const result = await tasksFromNote(user, id, [{ step_id: 'step-test-0', link_task_id: foreign.id }], locale);
    assert.equal(result.tasks[0].status, 'stale');
    assert.equal(result.tasks[0].id, null);
    assert.doesNotMatch(JSON.stringify(result), /Texto privado/);
  });
});
