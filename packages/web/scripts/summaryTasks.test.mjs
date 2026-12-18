import assert from 'node:assert/strict';
import { it } from 'node:test';
import { stepPatchFromTask } from '../src/components/features/notes/summaryTasks.ts';

it('only forwards edited step fields, including independent time edits and explicit clears', () => {
  assert.deepEqual(stepPatchFromTask({ title: 'Edited' }), { text: 'Edited' });
  assert.deepEqual(stepPatchFromTask({ time: '12:30' }), { time: '12:30' });
  assert.deepEqual(stepPatchFromTask({ dueDate: '2026-12-17' }), { dueDate: '2026-12-17' });
  assert.deepEqual(stepPatchFromTask({ category: 'Home' }), { category: 'Home' });
  assert.deepEqual(stepPatchFromTask({ time: '', dueDate: undefined }), { time: null });
  assert.deepEqual(stepPatchFromTask({ category: '', dueDate: '' }), { category: null, dueDate: null });
});
