import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { BadRequestError } from 'openai';
import { inspect } from 'node:util';
import { accessLog } from '../middleware/accessLog';
import { keepWordsOutOfLog } from './safeLog';

const SECRET = 'segredo-da-pessoa';
const logged = (...args: unknown[]) => keepWordsOutOfLog(args).map((arg) => (typeof arg === 'string' ? arg : inspect(arg, { depth: 9 }))).join(' ');

test('a database error keeps its codes, not the row', () => {
  const error = Object.assign(new Error(`invalid input syntax for type date: "${SECRET} "com aspas" no meio"`), {
    code: '22007', table: 'tasks', detail: `Failing row contains (1, ${SECRET}).`, where: `unnamed portal = '${SECRET}'`, parameters: [SECRET],
  });
  const line = logged('Error creating task:', error);
  assert.ok(!line.includes(SECRET), line);
  assert.match(line, /^Error creating task: Error code=22007 table=tasks: invalid input syntax for type date/);
  assert.match(line, /\n\s+at .*safeLog\.test/);
});

test('an OpenAI error keeps status and code, not the message that quotes the request', () => {
  const error = new BadRequestError(400, { message: `Invalid content: ${SECRET}`, code: 'invalid_value', type: 'invalid_request_error' }, undefined, new Headers({ 'x-request-id': 'req_1' }));
  const line = logged('failed:', { userId: 'u1', error });
  assert.ok(!line.includes(SECRET), line);
  assert.match(line, /u1/);
  assert.match(line, /BadRequestError status=400 code=invalid_value type=invalid_request_error requestID=req_1/);
});

test('JSON.parse errors, error.message fields and causes lose the content too', () => {
  let parse: unknown;
  try { JSON.parse(`${SECRET} {`); } catch (error) { parse = error; }
  const caused = Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error(`connect '${SECRET}'`), { code: 'ECONNREFUSED' }) });
  for (const args of [[parse], [{ error: parse }], [{ error: `File "${SECRET}" is too big` }], [{ message: `unknown name '${SECRET}'` }], [caused]]) {
    const line = logged(...args);
    assert.ok(!line.includes(SECRET), line);
  }
  assert.match(logged(caused), /fetch failed <- Error code=ECONNREFUSED/);
});

test('a loose stack, or one inside an object, keeps only the places in the code', () => {
  const error = new Error(`date/time field value out of range: "${SECRET}"\n   at home ${SECRET}`);
  for (const args of [['Error stack:', error.stack], [{ stack: error.stack }]]) {
    const line = logged(...args);
    assert.ok(!line.includes(SECRET), line);
    assert.match(line, /at .*safeLog\.test/);
  }
});

test('ids, counts and plain phrases go through untouched', () => {
  const args = ['[gmailQueue] scanned=%d', 3, { userId: 'u1', status: 'sent' }, null, undefined, ['a']];
  assert.deepEqual(keepWordsOutOfLog(args), args);
});

test('the access log has the path, never what comes after the question mark', async () => {
  const lines: string[] = [];
  const app = express();
  app.use(accessLog({ write: (line) => { lines.push(line); } }));
  const router = express.Router();
  router.get('/search', (_req, res) => { res.json({}); });
  app.use('/api/users', router);
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    await (await fetch(`http://127.0.0.1:${port}/api/users/search?q=${SECRET}`, { headers: { referer: `https://app.test/?q=${SECRET}` } })).text();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    server.close();
  }
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes(SECRET), lines[0]);
  assert.match(lines[0], /"GET \/api\/users\/search HTTP\/1\.1" 200/);
});
