import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { allowsAdConversionEvents, clientPlatformProperties } from './clientPlatform';

const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
/** What React Native sends from the iPhone app and from the Android app. */
const IOS_APP = 'Jarvi/13 CFNetwork/3860.100.1 Darwin/25.1.0';
const ANDROID_APP = 'okhttp/4.12.0';

describe('allowsAdConversionEvents', () => {
  it('allows sign-ups made in a browser', () => {
    for (const ua of [SAFARI_IPHONE, CHROME_MAC, CHROME_ANDROID]) {
      assert.equal(allowsAdConversionEvents(ua), true, ua);
    }
  });

  it('leaves out the native apps', () => {
    assert.equal(clientPlatformProperties(IOS_APP).platform, 'iOS app');
    assert.equal(allowsAdConversionEvents(IOS_APP), false);
    assert.equal(allowsAdConversionEvents(ANDROID_APP), false);
  });

  it('leaves out requests with no or an unknown User-Agent', () => {
    assert.equal(allowsAdConversionEvents(undefined), false);
    assert.equal(allowsAdConversionEvents(''), false);
    assert.equal(allowsAdConversionEvents('curl/8.7.1'), false);
  });

  it('reads the first value of a repeated header', () => {
    assert.equal(allowsAdConversionEvents([CHROME_MAC, IOS_APP]), true);
  });
});
