import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { createGmailState, sealGmailHandoff } from '../../controllers/gmailController';
import {
  buildCalendarAuthUrl,
  createCalendarState,
  decryptCalendarToken,
  emailFromIdToken,
  encryptCalendarToken,
  grantsCalendarEvents,
  isGoogleCalendarConfigured,
  openCalendarHandoff,
  sealCalendarHandoff,
  verifyCalendarState,
} from './oauth';

const setEnv = () => {
  process.env.JWT_SECRET = 'a'.repeat(64);
  process.env.GOOGLE_CLIENT_ID_OAUTH = 'client-id.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'not-a-real-secret';
  process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:3001/api/google-calendar/callback';
  delete process.env.GOOGLE_CALENDAR_TOKEN_KEY;
};

describe('Google Calendar OAuth', () => {
  beforeEach(setEnv);

  it('is configured only with the client, the secret and the redirect URI', () => {
    assert.equal(isGoogleCalendarConfigured(), true);
    delete process.env.GOOGLE_CALENDAR_REDIRECT_URI;
    assert.equal(isGoogleCalendarConfigured(), false);
    assert.throws(() => buildCalendarAuthUrl('state'), /GOOGLE_CALENDAR_REDIRECT_URI/);
  });

  it('asks Google for offline access to calendar events, with our state', () => {
    const url = new URL(buildCalendarAuthUrl('the-state'));
    assert.equal(url.hostname, 'accounts.google.com');
    assert.equal(url.searchParams.get('access_type'), 'offline');
    assert.equal(url.searchParams.get('prompt'), 'consent');
    assert.equal(url.searchParams.get('state'), 'the-state');
    assert.equal(url.searchParams.get('redirect_uri'), process.env.GOOGLE_CALENDAR_REDIRECT_URI);
    assert.deepEqual(url.searchParams.get('scope')?.split(' '), [
      'openid',
      'email',
      'https://www.googleapis.com/auth/calendar.events',
    ]);
  });

  it('accepts its own state and nothing else', () => {
    const state = createCalendarState('user-1');
    assert.equal(verifyCalendarState(state), 'user-1');

    const [payload, signature] = state.split('.');
    const forged = Buffer.from(JSON.stringify({ uid: 'user-2', n: 'x', exp: Date.now() + 60_000 })).toString(
      'base64url',
    );
    assert.equal(verifyCalendarState(`${forged}.${signature}`), null);
    assert.equal(verifyCalendarState(`${payload}.${signature}.extra`), null);
    assert.equal(verifyCalendarState(payload), null);
    assert.equal(verifyCalendarState(undefined), null);
    // A Gmail state is signed for another purpose
    assert.equal(verifyCalendarState(createGmailState('user-1')), null);

    process.env.JWT_SECRET = 'b'.repeat(64);
    assert.equal(verifyCalendarState(state), null);
  });

  it('seals the handoff so only the server can read it, until it expires', () => {
    const handoff = { uid: 'user-1', at: 'access', rt: 'refresh', em: 'ana@example.com', exp: Date.now() + 60_000 };
    const sealed = sealCalendarHandoff(handoff);
    assert.ok(!sealed.includes('refresh'));
    assert.deepEqual(openCalendarHandoff(sealed), handoff);

    assert.equal(openCalendarHandoff(sealed.slice(0, -2) + 'xx'), null);
    assert.equal(openCalendarHandoff('garbage'), null);
    assert.equal(openCalendarHandoff(null), null);
    assert.equal(openCalendarHandoff(sealCalendarHandoff({ ...handoff, exp: Date.now() - 1 })), null);
    // A Gmail handoff is sealed with another key
    assert.equal(
      openCalendarHandoff(sealGmailHandoff({ uid: 'user-1', at: 'a', rt: 'r', exp: Date.now() + 60_000 })),
      null,
    );
  });

  it('encrypts stored tokens and refuses what it cannot read', () => {
    const stored = encryptCalendarToken('1//refresh-token', 'user-1');
    assert.ok(stored.startsWith('v1.'));
    assert.ok(!stored.includes('refresh-token'));
    assert.notEqual(stored, encryptCalendarToken('1//refresh-token', 'user-1'));
    assert.equal(decryptCalendarToken(stored, 'user-1'), '1//refresh-token');

    assert.equal(decryptCalendarToken('1//refresh-token', 'user-1'), null);
    assert.equal(decryptCalendarToken(null, 'user-1'), null);

    process.env.GOOGLE_CALENDAR_TOKEN_KEY = 'a-dedicated-key';
    assert.equal(decryptCalendarToken(stored, 'user-1'), null);
    assert.equal(decryptCalendarToken(encryptCalendarToken('t', 'user-1'), 'user-1'), 't');
  });

  it('does not open a stored token in another user\'s row', () => {
    const stored = encryptCalendarToken('1//refresh-token', 'user-1');
    assert.equal(decryptCalendarToken(stored, 'user-2'), null);
    assert.equal(decryptCalendarToken(stored, ''), null);
    assert.equal(decryptCalendarToken(stored, 'user-1'), '1//refresh-token');
  });

  it('reads the account e-mail from an id token', () => {
    const idToken = (claims: object) =>
      `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
    assert.equal(emailFromIdToken(idToken({ email: 'ana@example.com' })), 'ana@example.com');
    assert.equal(emailFromIdToken(idToken({ sub: '1' })), null);
    assert.equal(emailFromIdToken('nope'), null);
    assert.equal(emailFromIdToken(undefined), null);
  });

  it('notices when the calendar permission was not granted', () => {
    assert.ok(grantsCalendarEvents('openid email https://www.googleapis.com/auth/calendar.events'));
    assert.equal(grantsCalendarEvents('openid email'), false);
    assert.equal(grantsCalendarEvents('https://www.googleapis.com/auth/calendar.events.readonly'), false);
    assert.equal(grantsCalendarEvents(undefined), false);
  });
});
