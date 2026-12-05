import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import jwt from 'jsonwebtoken';

import {
  APPLE_ISSUER,
  AppleJwk,
  AppleTokenError,
  resetAppleKeysCache,
  verifyAppleIdentityToken,
} from './appleAuth';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const appleKey: AppleJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'key-1', alg: 'RS256', use: 'sig' } as AppleJwk;
const loadKeys = async () => [appleKey];
const audiences = ['com.jarvi.app'];

const sign = (claims: Record<string, unknown>, options: jwt.SignOptions = {}, key: crypto.KeyObject = privateKey) =>
  jwt.sign({ email_verified: 'true', ...claims }, key, {
    algorithm: 'RS256',
    keyid: 'key-1',
    issuer: APPLE_ISSUER,
    audience: 'com.jarvi.app',
    subject: '001234.abcd',
    expiresIn: '10m',
    ...options,
  });

describe('verifyAppleIdentityToken', () => {
  beforeEach(() => resetAppleKeysCache());

  it('reads the Apple id and e-mail of a valid token', async () => {
    const identity = await verifyAppleIdentityToken(sign({ email: 'Ana@privaterelay.appleid.com' }), { audiences, loadKeys });
    assert.deepEqual(identity, { sub: '001234.abcd', email: 'ana@privaterelay.appleid.com', emailVerified: true });
  });

  it('accepts a token without e-mail (Apple can leave it out after the first sign-in)', async () => {
    const identity = await verifyAppleIdentityToken(sign({ email_verified: undefined }), { audiences, loadKeys });
    assert.equal(identity.email, null);
    assert.equal(identity.emailVerified, false);
  });

  it('refuses a token for another app', async () => {
    await assert.rejects(
      verifyAppleIdentityToken(sign({}, { audience: 'com.other.app' }), { audiences, loadKeys }),
      AppleTokenError,
    );
  });

  it('refuses a token from another issuer', async () => {
    await assert.rejects(
      verifyAppleIdentityToken(sign({}, { issuer: 'https://evil.example' }), { audiences, loadKeys }),
      AppleTokenError,
    );
  });

  it('refuses an expired token', async () => {
    await assert.rejects(
      verifyAppleIdentityToken(sign({ iat: Math.floor(Date.now() / 1000) - 3600 }, { expiresIn: '1m' }), { audiences, loadKeys }),
      AppleTokenError,
    );
  });

  it('refuses a token signed with a key that is not Apple’s', async () => {
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    await assert.rejects(verifyAppleIdentityToken(sign({}, {}, other), { audiences, loadKeys }), AppleTokenError);
  });

  describe('when Apple rotates its keys', () => {
    const newPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const newKey: AppleJwk = { ...newPair.publicKey.export({ format: 'jwk' }), kid: 'key-2', alg: 'RS256', use: 'sig' } as AppleJwk;
    let now = 1_000_000;
    let served: AppleJwk[] = [appleKey];
    let loads = 0;
    const rotating = async () => {
      loads += 1;
      return served;
    };

    beforeEach(() => {
      now = 1_000_000;
      served = [appleKey];
      loads = 0;
      mock.method(Date, 'now', () => now);
    });
    afterEach(() => mock.restoreAll());

    it('fetches again and accepts a token signed with the new key', async () => {
      await verifyAppleIdentityToken(sign({}), { audiences, loadKeys: rotating });
      assert.equal(loads, 1);

      served = [newKey];
      now += 2 * 60 * 1000;
      const identity = await verifyAppleIdentityToken(sign({}, { keyid: 'key-2' }, newPair.privateKey), { audiences, loadKeys: rotating });
      assert.equal(identity.sub, '001234.abcd');
      assert.equal(loads, 2);
    });

    it('still refuses a key Apple does not publish after fetching again', async () => {
      await verifyAppleIdentityToken(sign({}), { audiences, loadKeys: rotating });
      now += 2 * 60 * 1000;
      await assert.rejects(verifyAppleIdentityToken(sign({}, { keyid: 'unknown' }), { audiences, loadKeys: rotating }), AppleTokenError);
      assert.equal(loads, 2);
    });

    it('does not fetch for every unknown key: one fetch per minute at most', async () => {
      await verifyAppleIdentityToken(sign({}), { audiences, loadKeys: rotating });
      for (let i = 0; i < 5; i += 1) {
        await assert.rejects(verifyAppleIdentityToken(sign({}, { keyid: `bad-${i}` }), { audiences, loadKeys: rotating }), AppleTokenError);
      }
      assert.equal(loads, 1);
    });

    it('shares one fetch between sign-ins that arrive together', async () => {
      await Promise.all([1, 2, 3].map(() => verifyAppleIdentityToken(sign({}), { audiences, loadKeys: rotating })));
      assert.equal(loads, 1);
    });
  });

  it('refuses something that is not a JWT', async () => {
    await assert.rejects(verifyAppleIdentityToken('not-a-token', { audiences, loadKeys }), AppleTokenError);
  });
});
