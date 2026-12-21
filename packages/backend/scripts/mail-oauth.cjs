'use strict';
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { launch } = require('./mail-oauth-server.cjs');

async function prompt(provider) {
  const input = createInterface({
    input: process.stdin, terminal: true, historySize: 0,
    output: new Writable({ write(_chunk, _encoding, done) { done(); } }),
  });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  input.on('SIGINT', cancel);
  input.on('close', cancel);
  const timer = setTimeout(cancel, 180000);
  const ask = async label => {
    process.stdout.write(label + ' (hidden) ');
    const value = await input.question('', { signal: controller.signal });
    process.stdout.write('\n');
    return value.trim();
  };
  try {
    console.log('Only dedicated test accounts with synthetic mail. Provider: ' + provider);
    return {
      email: await ask('Exact test mailbox address'),
      clientId: await ask('Web client ID'),
      secret: await ask('Web client secret'),
    };
  } finally {
    clearTimeout(timer);
    input.close();
  }
}

const args = process.argv.slice(2);
if (!args.length || (args.length === 1 && args[0] === '--check')) {
  launch({ mode: 'check', provider: 'gmail' }).catch(failed);
} else if (args[0] === '--live' && ['gmail', 'outlook'].includes(args[1]) &&
    (args.length === 2 || (args.length === 3 && args[2] === '--body'))) {
  launch({ mode: 'live', provider: args[1], body: args.length === 3, prompt }).catch(failed);
} else {
  console.error('Usage: mail-oauth.sh --check | --live gmail|outlook [--body]');
  process.exitCode = 2;
}

function failed(error) {
  console.error(error.code === 'EADDRINUSE' ? 'Port 3001 occupied. No service replaced.' :
    'Isolated OAuth launch failed. Check the launcher, local terminal and test settings.');
  process.exitCode = 1;
}
