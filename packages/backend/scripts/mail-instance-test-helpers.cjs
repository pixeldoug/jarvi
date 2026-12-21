// Integration check for the credential-free instance itself. No live providers.
'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

async function start(t, full = false) {
  const child = spawn('/bin/sh', [join(__dirname, 'mail-instance.sh'), '--ephemeral', ...(full === 'arrivals' ? ['--arrivals'] : full ? ['--full'] : [])], {
    stdio: ['ignore', 'pipe', 'inherit'],
    // These harmless settings must not cross the launcher's environment boundary.
    env: { PATH: process.env.PATH, NODE_ENV: 'development', VITE_PUBLIC_TEST: 'not-inherited' },
  });
  const finished = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
    const [code] = await finished;
    assert.equal(code, 0);
  };
  t.after(stop);
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    if (!line.startsWith('Jarvi local ')) continue;
    const addresses = JSON.parse(line.slice('Jarvi local '.length));
    assert.equal(new Set(addresses).size, 2);
    for (const address of addresses) assert.match(address, /^http:\/\/127\.0\.0\.1:\d+$/);
    return { addresses, stop };
  }
  throw new Error('No loopback listeners');
}

async function read(origin, path, expected = 200, options = {}) {
  const response = await fetch(origin + path, { ...options, redirect: 'error' });
  assert.equal(response.status, expected, path);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
  if (expected === 200) return response.json();
}

const post = (origin, path, data, expected = 200, headers = {}) =>
  read(origin, path, expected, {
    method: 'POST', body: JSON.stringify(data),
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Jarvi-Simulation': '1', ...headers },
  });

module.exports = { start, read, post };
