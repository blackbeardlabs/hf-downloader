const { test } = require('node:test');
const assert = require('node:assert/strict');

const { isAllowedExternalUrl, isSameOriginUrl } = require('../electron/navigation');

test('only http and https URLs may be opened externally', () => {
  assert.equal(isAllowedExternalUrl('http://example.com/model'), true);
  assert.equal(isAllowedExternalUrl('https://example.com/model?download=1'), true);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('file:///etc/passwd'), false);
  assert.equal(isAllowedExternalUrl('data:text/html,<h1>hi</h1>'), false);
  assert.equal(isAllowedExternalUrl('mailto:user@example.com'), false);
  assert.equal(isAllowedExternalUrl('not a url'), false);
  assert.equal(isAllowedExternalUrl(''), false);
});

test('navigation is only allowed within the local app origin', () => {
  const origin = 'http://127.0.0.1:3021';
  assert.equal(isSameOriginUrl('http://127.0.0.1:3021/', origin), true);
  assert.equal(isSameOriginUrl('http://127.0.0.1:3021/jobs?id=2', origin), true);
  assert.equal(isSameOriginUrl('http://127.0.0.1:3021/#models', origin), true);
  assert.equal(isSameOriginUrl('http://127.0.0.1:4000/', origin), false);
  assert.equal(isSameOriginUrl('http://localhost:3021/', origin), false);
  assert.equal(isSameOriginUrl('https://example.com/', origin), false);
  assert.equal(isSameOriginUrl('javascript:alert(1)', origin), false);
  assert.equal(isSameOriginUrl('data:text/html,<h1>hi</h1>', origin), false);
  assert.equal(isSameOriginUrl('not a url', origin), false);
});
