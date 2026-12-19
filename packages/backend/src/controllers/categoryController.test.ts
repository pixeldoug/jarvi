import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import type { Request, Response } from 'express';
import * as database from '../database';
import { deleteCategory, reorderCategories, updateCategory } from './categoryController';

function postgres(t: TestContext) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.startsWith('SELECT * FROM categories')) return { rows: [{ id: 'cat', name: 'Work' }] };
      if (sql.includes('FROM lists')) return { rows: [{ id: 'list', category_names: '["Other"," WORK "]' }] };
      return { rows: [] };
    },
    release() {},
  };
  t.mock.method(database, 'isPostgreSQL', () => true);
  t.mock.method(database, 'getPool', () => ({ connect: async () => client }));
  return queries;
}

const request = (body: object) => ({
  user: { id: 'owner' }, params: { id: 'cat' }, body,
}) as unknown as Request;

const response = (expected: number) => ({
  status(code: number) { assert.equal(code, expected); return this; },
  json() {},
  send() {},
}) as unknown as Response;

for (const action of ['rename', 'delete']) {
  it(`locks notes then tasks by ID during category ${action} in PostgreSQL`, async t => {
    const queries = postgres(t);
    const rename = action === 'rename';
    if (rename) await updateCategory(request({ name: ' Team ' }), response(200));
    else await deleteCategory(request({}), response(204));

    const locks = queries.filter(q => q.sql.includes('FOR UPDATE'));
    assert.equal(locks.length, 3);
    assert.match(locks[0].sql, /FROM categories WHERE id = \$1 AND user_id = \$2 FOR UPDATE/);
    assert.deepEqual(locks[0].params, ['cat', 'owner']);
    for (const [index, table] of ['notes', 'tasks'].entries()) {
      const { sql, params } = locks[index + 1];
      assert.ok(sql.includes(`FROM ${table} WHERE user_id = $1 AND LOWER(TRIM(category)) = $2 ORDER BY id FOR UPDATE`));
      assert.ok(sql.includes(`UPDATE ${table} SET category`));
      assert.deepEqual(params.slice(0, 3), ['owner', 'work', rename ? 'Team' : null]);
    }
    const list = queries.find(q => q.sql.startsWith('UPDATE lists'));
    assert.equal(list?.params[0], rename ? '["Other","Team"]' : '["Other"]');
    assert.equal(queries[queries.length - 1].sql, 'COMMIT');
  });
}

it('locks categories in ID order without changing the requested positions', async t => {
  const queries = postgres(t);
  await reorderCategories(request({ ids: ['z', 'a'] }), response(204));
  assert.match(queries[1].sql, /FROM categories .*ORDER BY id FOR UPDATE/);
  assert.deepEqual(queries[1].params, ['owner', ['z', 'a']]);
  assert.deepEqual(queries.slice(2, 4).map(q => q.params), [[1, 'z', 'owner'], [2, 'a', 'owner']]);
  assert.equal(queries[4].sql, 'COMMIT');
});
