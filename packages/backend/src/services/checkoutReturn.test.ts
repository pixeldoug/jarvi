import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { hasLiveSubscription, resolveReturnUrl } from './checkoutReturn';

const ENV_KEYS = ['NODE_ENV', 'APP_URL', 'FRONTEND_ORIGINS', 'FRONTEND_URL', 'CORS_ORIGIN'] as const;
let saved: Record<string, string | undefined>;

function setEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string>>): void {
  for (const key of ENV_KEYS) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
}

describe('resolveReturnUrl', () => {
  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  });
  afterEach(() => {
    setEnv(saved);
  });

  describe('in production', () => {
    it('accepts a URL of the app, with or without APP_URL', () => {
      setEnv({ NODE_ENV: 'production' });
      assert.equal(
        resolveReturnUrl('https://app.jarvi.life/?checkout=success', '/?checkout=success'),
        'https://app.jarvi.life/?checkout=success',
      );
      setEnv({ NODE_ENV: 'production', APP_URL: 'https://app.jarvi.life' });
      assert.equal(
        resolveReturnUrl('https://app.jarvi.life/notas?x=1#y', '/?checkout=cancel'),
        'https://app.jarvi.life/notas?x=1#y',
      );
    });

    it('accepts a Vercel preview of ours and an origin configured for CORS', () => {
      setEnv({ NODE_ENV: 'production', FRONTEND_ORIGINS: 'https://beta.jarvi.life/' });
      assert.equal(
        resolveReturnUrl('https://jarvi-web-abc123-stridesdigitals-projects.vercel.app/', '/'),
        'https://jarvi-web-abc123-stridesdigitals-projects.vercel.app/',
      );
      assert.equal(resolveReturnUrl('https://beta.jarvi.life/a', '/'), 'https://beta.jarvi.life/a');
    });

    it('sends a foreign URL to APP_URL instead', () => {
      setEnv({ NODE_ENV: 'production', APP_URL: 'https://app.jarvi.life' });
      assert.equal(
        resolveReturnUrl('https://evil.example/?checkout=success', '/?checkout=success'),
        'https://app.jarvi.life/?checkout=success',
      );
      assert.equal(
        resolveReturnUrl('https://app.jarvi.life.evil.example/', '/?checkout=success'),
        'https://app.jarvi.life/?checkout=success',
      );
      assert.equal(resolveReturnUrl('javascript:alert(1)', '/x'), 'https://app.jarvi.life/x');
    });

    it('is not fooled by userinfo, protocol-relative, backslash or port tricks', () => {
      setEnv({ NODE_ENV: 'production', APP_URL: 'https://app.jarvi.life' });
      const home = 'https://app.jarvi.life/';
      assert.equal(resolveReturnUrl('https://app.jarvi.life@evil.example/', '/'), home);
      assert.equal(resolveReturnUrl('//evil.example/', '/'), home);
      assert.equal(resolveReturnUrl('/\\evil.example/', '/'), home);
      assert.equal(resolveReturnUrl('https://app.jarvi.life:8443/', '/'), home);
      assert.equal(resolveReturnUrl('http://app.jarvi.life/', '/'), home);
      assert.equal(resolveReturnUrl('https://app.jarvi.life./', '/'), home);
    });

    it('has no address when the client names none of ours and APP_URL is unset', () => {
      setEnv({ NODE_ENV: 'production' });
      assert.equal(resolveReturnUrl(undefined, '/?checkout=success'), null);
      assert.equal(resolveReturnUrl('https://evil.example/', '/?checkout=success'), null);
      assert.equal(resolveReturnUrl('/relative', '/?checkout=success'), null);
    });

    it('never returns localhost', () => {
      setEnv({ NODE_ENV: 'production' });
      assert.equal(resolveReturnUrl('http://localhost:3000/?checkout=success', '/'), null);
      setEnv({ NODE_ENV: 'production', APP_URL: 'http://localhost:3000' });
      assert.equal(resolveReturnUrl(undefined, '/?checkout=success'), null);
      assert.equal(resolveReturnUrl('http://127.0.0.1:3000/', '/?checkout=success'), null);
      setEnv({ NODE_ENV: 'production', APP_URL: 'https://app.jarvi.life' });
      assert.equal(
        resolveReturnUrl('http://localhost:3000/', '/?checkout=success'),
        'https://app.jarvi.life/?checkout=success',
      );
    });

    it('treats an APP_URL that is not a URL as unset', () => {
      setEnv({ NODE_ENV: 'production', APP_URL: 'app.jarvi.life' });
      assert.equal(resolveReturnUrl(undefined, '/'), null);
      assert.equal(resolveReturnUrl('https://app.jarvi.life/', '/'), 'https://app.jarvi.life/');
    });
  });

  describe('outside production', () => {
    it('defaults to localhost:3000', () => {
      setEnv({ NODE_ENV: 'development' });
      assert.equal(resolveReturnUrl(undefined, '/?checkout=success'), 'http://localhost:3000/?checkout=success');
      assert.equal(resolveReturnUrl('/notas', '/'), 'http://localhost:3000/notas');
    });

    it('accepts any localhost port and refuses a foreign URL', () => {
      setEnv({ NODE_ENV: 'development' });
      assert.equal(resolveReturnUrl('http://localhost:4173/?a=1', '/'), 'http://localhost:4173/?a=1');
      assert.equal(resolveReturnUrl('https://evil.example/', '/?checkout=cancel'), 'http://localhost:3000/?checkout=cancel');
    });
  });
});

describe('hasLiveSubscription', () => {
  it('is true for a Stripe subscription that is running or owed', () => {
    for (const status of ['active', 'past_due', 'trialing']) {
      assert.equal(hasLiveSubscription({ stripe_subscription_id: 'sub_1', subscription_status: status }), true, status);
    }
  });

  it('is false for the app trial, Grátis and a cancelled subscription', () => {
    assert.equal(hasLiveSubscription({ stripe_subscription_id: null, subscription_status: 'trialing' }), false);
    assert.equal(hasLiveSubscription({ stripe_subscription_id: null, subscription_status: 'none' }), false);
    assert.equal(hasLiveSubscription({ stripe_subscription_id: 'sub_1', subscription_status: 'canceled' }), false);
    assert.equal(hasLiveSubscription({ stripe_subscription_id: 'sub_1', subscription_status: 'none' }), false);
    assert.equal(hasLiveSubscription(null), false);
  });
});
