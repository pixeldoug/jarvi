import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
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

  it('refuses a token naming an unknown key, after fetching the keys again', async () => {
    let loads = 0;
    const counting = async () => {
      loads += 1;
      return [appleKey];
    };
    await assert.rejects(
      verifyAppleIdentityToken(sign({}, { keyid: 'rotated' }), { audiences, loadKeys: counting }),
      AppleTokenError,
    );
    assert.equal(loads, 1);
  });

  it('refuses something that is not a JWT', async () => {
    await assert.rejects(verifyAppleIdentityToken('not-a-token', { audiences, loadKeys }), AppleTokenError);
  });
});
