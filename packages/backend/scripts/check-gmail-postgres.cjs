// Disposable PostgreSQL integration test. No pull, host mount, published port,
// inherited database connection, remote Docker context or provider credentials.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, rmdirSync } = require('node:fs');
const { createServer } = require('node:net');
const { resolve } = require('node:path');

const version = process.argv[2] ?? '16';
assert.match(version, /^(12|15|16)$/);
const image = 'postgres:' + version + '-alpine';
const env = { PATH: process.env.PATH };
const host = ['--host', 'unix:///var/run/docker.sock'];
function docker(...args) {
  return execFileSync('docker', [...host, ...args], { env, encoding: 'utf8', timeout: 40_000 }).trim();
}
const local = docker('image', 'inspect', image, '--format', '{{.Id}}');
assert.match(local, /^sha256:[0-9a-f]{64}$/);
const folder = mkdtempSync('/tmp/jarvi-gmail-pg-');
env.DOCKER_CONFIG = folder + '/docker';
mkdirSync(env.DOCKER_CONFIG);
const tag = folder.split('-').pop();
const data = '/tmp/cluster';
let container;
let tests;
const relay = createServer(socket => {
  // Only the private Unix socket in our 0700 directory is visible to Node.
  // SQL travels through stdin/stdout into the container's own loopback.
  const bridge = spawn('docker', [...host, 'exec', '-i', container, 'nc', '127.0.0.1', '5432'],
    { env, stdio: ['pipe', 'pipe', 'inherit'] });
  socket.on('error', () => socket.destroy());
  bridge.stdin.on('error', () => socket.destroy());
  bridge.on('error', () => socket.destroy());
  socket.once('close', () => { if (bridge.exitCode === null) bridge.kill(); });
  socket.pipe(bridge.stdin);
  bridge.stdout.pipe(socket);
});

async function suite(stage) {
  const args = ['--require', 'ts-node/register/transpile-only', '--test'];
  if (stage === 'recover') args.push('--test-name-pattern=^Postgres recovery');
  args.push('src/services/mail/gmailPush/gmailPush.test.ts');
  tests = spawn(process.execPath, args, { cwd: resolve(__dirname, '..'), stdio: 'inherit',
    env: { PATH: env.PATH, NODE_ENV: 'test', JARVI_GMAIL_PG_LAB: folder, JARVI_GMAIL_PG_STAGE: stage } });
  const [status] = await once(tests, 'exit');
  assert.equal(status, 0, 'Postgres test failed at ' + stage);
}

async function run() {
  const id = docker('run', '--detach', '--rm', '--init', '--pull=never', '--network=none', '--read-only',
    '--user=postgres', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--tmpfs=/tmp:rw,nosuid,nodev,mode=1777,size=384m', '--tmpfs=/var/lib/postgresql/data:rw,size=1m',
    '--label=jarvi.test=gmail-postgres', '--entrypoint=/bin/sh', local, '-c', 'exec sleep 600');
  assert.match(id, /^[a-f0-9]{64}$/);
  container = id;
  const inside = (...args) => docker('exec', id, ...args);
  inside('sh', '-c', 'command -v nc');
  inside('initdb', '-D', data, '-U', 'gmail_fixture', '--auth=trust', '--encoding=UTF8', '--locale=C');
  inside('pg_ctl', '-D', data, '-l', '/tmp/test.log', '-o',
    '-k /tmp -h 127.0.0.1 -c shared_buffers=32MB -c jarvi.lab=' + tag, '-w', 'start');
  inside('createdb', '-h', '/tmp', '-U', 'gmail_fixture', 'gmail_lab');
  const sql = statement => inside('psql', '-XAt', '-U', 'gmail_fixture', '-h', '/tmp', '-d', 'gmail_lab', '-c', statement);
  const boot = () => sql('SELECT pg_postmaster_start_time()');
  const started = boot();
  console.log('Local PostgreSQL', sql('SHOW server_version'), 'isolated in tmpfs');
  relay.listen(folder + '/.s.PGSQL.5432');
  await once(relay, 'listening');
  await suite('write');
  // Abruptly stop this throwaway cluster without a clean checkpoint. WAL
  // must recover committed state before a brand new Node process reads it.
  inside('pg_ctl', '-D', data, '-l', '/tmp/test.log', '-m', 'immediate', '-w', 'restart');
  assert.notEqual(boot(), started);
  console.log('Postmaster restarted, running recovery in a fresh process');
  await suite('recover');
}

function cleanup() {
  if (tests?.exitCode === null) tests.kill();
  if (relay.listening) relay.close();
  if (container) {
    docker('rm', '--force', '--volumes', container);
    assert.equal(docker('ps', '-aq', '--filter', 'id=' + container), '');
    console.log('Removed disposable database and verified container removal');
    container = undefined;
  }
  rmdirSync(env.DOCKER_CONFIG);
  rmdirSync(folder);
}
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => {
  try { cleanup(); } finally { process.exit(1); }
});
run().finally(cleanup).catch(error => { console.error(error.message); process.exitCode = 1; });
