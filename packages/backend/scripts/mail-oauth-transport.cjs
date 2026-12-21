// Loaded only inside the dedicated process. No native fetch fallback.
'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const { Socket } = require('node:net');
const assert = require('node:assert/strict');
const messages = require('./mail-fixtures.cjs');

const activity = new AsyncLocalStorage();
const destinations = {
  gmail: {
    host: 'https://gmail.googleapis.com', base: '/gmail/v1/users/me',
    token: 'https://oauth2.googleapis.com/token', identity: '/gmail/v1/users/me/profile',
  },
  outlook: {
    host: 'https://graph.microsoft.com', base: '/v1.0/me',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', identity: '/oidc/userinfo',
  },
};

// Block new sockets by default, including local proxies, telemetry and workers.
// Only the real launcher can select the native transport. Unit/browser tests
// inject a fixture function and keep the socket block in force for every call.
function isolate(live) {
  const native = global.fetch;
  const connect = Socket.prototype.connect;
  const outbound = new AsyncLocalStorage();
  Socket.prototype.connect = function (...args) {
    if (!live || !outbound.getStore()) throw new Error('No outbound connections');
    return connect.apply(this, args);
  };
  global.fetch = async () => { throw new Error('No external transport'); };
  if (live) return (input, init) => outbound.run(true, () => native(input, init));
}

function allow(provider, step, input, init) {
  const rule = destinations[provider];
  if (!rule || !step || init?.redirect !== 'error') return false;
  if (init.method === 'POST') {
    if (input !== rule.token || !(init.body instanceof URLSearchParams)) return false;
    const grant = init.body.get('grant_type');
    return (step === 'complete' && grant === 'authorization_code') ||
      (['preview', 'analyze'].includes(step) && grant === 'refresh_token');
  }
  if (init.method !== 'GET' || init.body !== undefined) return false;
  const url = new URL(input);
  if (url.username || url.password || url.hash || url.origin !== rule.host) return false;
  const path = url.pathname;
  const gmail = provider === 'gmail';
  if (step === 'complete') return path === rule.identity &&
    url.search === (gmail ? '?fields=emailAddress' : '');
  if (step === 'preview') {
    if (!gmail) return path === rule.base + '/mailFolders/inbox/messages' &&
      url.searchParams.get('$select') === 'id,subject' && url.searchParams.get('$top') === '10' &&
      url.searchParams.size === 3 && url.searchParams.get('$orderby') === 'receivedDateTime desc';
    if (path === rule.base + '/messages') return url.searchParams.size === 3 &&
      url.searchParams.get('labelIds') === 'INBOX' && url.searchParams.get('maxResults') === '10' &&
      url.searchParams.get('fields') === 'messages(id)';
  }
  const prefix = rule.base + '/messages/';
  if (!path.startsWith(prefix) || !/^[\w+=/-]+$/.test(decodeURIComponent(path.slice(prefix.length))) ||
      path.slice(prefix.length).includes('/')) return false;
  if (step === 'preview' && gmail) return url.searchParams.size === 3 &&
    url.searchParams.get('format') === 'metadata' && url.searchParams.get('metadataHeaders') === 'Subject' &&
    url.searchParams.get('fields') === 'payload/headers(name,value)';
  if (step !== 'analyze') return false;
  return gmail ? url.searchParams.size === 2 && url.searchParams.get('format') === 'full' &&
    url.searchParams.get('fields') === 'internalDate,payload' : url.search === '?$select=body,receivedDateTime';
}

function install({ provider, email, transport, body }) {
  const { providers } = require('../src/services/mail/providers');
  const analysis = require('../src/services/mail/analysis');
  const original = providers[provider];
  const fixtures = messages[provider];
  // Only the matching test address may produce a grant. In particular a
  // missing Graph email claim is not an excuse to fetch a broader profile.
  providers[provider] = {
    ...original,
    async account(access) {
      const identity = await original.account(access);
      if (identity.email?.toLowerCase() !== email) throw new Error('Unexpected test account');
      return identity;
    },
    async inbox(access, active, signal) {
      const rows = await original.inbox(access, active, signal);
      return rows.filter(row => fixtures.some(([subject]) => row.subject === '[Jarvi OAuth] ' + subject));
    },
  };

  // Install before loading connections/tasks. No OpenAI key, vendor SDK,
  // external inference or generic prompt endpoint in this process.
  assert.equal(process.env.OPENAI_API_KEY, undefined);
  analysis.aiConfigured = () => body;
  analysis.extractTasks = async (message, zone, locale) => {
    assert.ok(body && activity.getStore() === 'analyze');
    const normalize = text => text.replace(/\s+/g, ' ').trim();
    const fixture = fixtures.find(([, text]) => normalize(message.text) === normalize(text));
    if (!fixture) return [];
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(message.receivedAt);
    const tomorrow = new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    return fixture[2].map(([pt, en, dueDate]) => ({
      title: locale === 'en-US' ? en : pt,
      dueDate: dueDate === '2032-03-18' ? tomorrow : dueDate,
    }));
  };
  global.fetch = async (input, init) => {
    const step = activity.getStore();
    if ((!body && step === 'analyze') || !allow(provider, step, input, init)) throw new Error('Request denied');
    return transport(input, init);
  };
  return (step, action) => activity.run(step, action);
}

module.exports = { allow, isolate, install };
