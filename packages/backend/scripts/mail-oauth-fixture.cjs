// Test-only provider transport. The process cannot open outbound sockets.
'use strict';
const assert = require('node:assert/strict');
const { launch } = require('./mail-oauth-server.cjs');
const messages = require('./mail-fixtures.cjs');
const provider = process.argv[2];
const settings = { clientId: 'fixture-client', secret: 'server-only-fixture', email: 'lab@example.test' };
const gmail = provider === 'gmail';

async function transport(input, init) {
  const url = new URL(input);
  if (init.method === 'POST') {
    assert.equal(init.body.get('client_secret'), settings.secret);
    const code = init.body.get('code') || init.body.get('refresh_token');
    assert.ok(['basic', 'wrong', 'body'].includes(code));
    const scope = require('../src/services/mail/providers').providers[provider].scopes(code === 'body').join(' ');
    return Response.json({ scope, access_token: code, refresh_token: code });
  }
  const token = new Headers(init.headers).get('authorization');
  const email = token === 'Bearer wrong' ? 'different@example.test' : settings.email;
  if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: email });
  if (url.pathname.endsWith('/userinfo')) return Response.json({ sub: email, email });
  const [subject, text] = messages[provider][0];
  const subjects = ['[Jarvi OAuth] ' + subject, 'Unrelated synthetic subject'];
  if (url.pathname.endsWith('/messages')) {
    return Response.json(gmail
      ? { messages: [{ id: '0' }, { id: '1' }] }
      : { value: subjects.map((subject, index) => ({ id: String(index), subject })) });
  }
  if (url.searchParams.get('format') === 'metadata') {
    return Response.json({ payload: { headers: [{ name: 'Subject', value: subjects[url.pathname.endsWith('/0') ? 0 : 1] }] } });
  }
  assert.ok(token === 'Bearer body' && url.pathname.endsWith('/messages/0'));
  const date = '2031-04-03T01:20:00Z';
  return Response.json(gmail
    ? { internalDate: String(Date.parse(date)), payload: {
        mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') },
      } }
    : { receivedDateTime: date, body: { contentType: 'text', content: text } });
}

launch({ mode: 'fixture', provider, body: process.argv[3] === 'body', fixture: { settings, transport } })
  .catch(() => { console.error('Fixture setup failed'); process.exitCode = 1; });
