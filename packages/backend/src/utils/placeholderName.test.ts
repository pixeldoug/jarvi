import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { WHATSAPP_PLACEHOLDER_NAME, firstNameForMatching } from './placeholderName';

describe('firstNameForMatching', () => {
  it('returns the first word of a real name', () => {
    assert.equal(firstNameForMatching('  Ana Maria Souza '), 'Ana');
  });

  it('returns undefined for the placeholder, with or without spaces around it', () => {
    assert.equal(firstNameForMatching(WHATSAPP_PLACEHOLDER_NAME), undefined);
    assert.equal(firstNameForMatching(` ${WHATSAPP_PLACEHOLDER_NAME} `), undefined);
  });

  it('keeps a real name that only starts with the placeholder word', () => {
    assert.equal(firstNameForMatching(`${WHATSAPP_PLACEHOLDER_NAME} Silva`), WHATSAPP_PLACEHOLDER_NAME);
  });

  it('returns undefined when there is no name', () => {
    assert.equal(firstNameForMatching(''), undefined);
    assert.equal(firstNameForMatching(null), undefined);
    assert.equal(firstNameForMatching(undefined), undefined);
    assert.equal(firstNameForMatching(42), undefined);
  });
});
