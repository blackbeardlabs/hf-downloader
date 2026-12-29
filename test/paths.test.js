const { test } = require('node:test');
const assert = require('node:assert/strict');

const { filenameFromUrl } = require('../paths');

test('filenameFromUrl accepts http and https URLs', () => {
  assert.equal(filenameFromUrl('https://example.com/models/model.gguf', 0), 'model.gguf');
  assert.equal(filenameFromUrl('http://example.com/a/b/archive.tar.gz?download=1', 0), 'archive.tar.gz');
  assert.equal(filenameFromUrl('https://example.com/', 0), 'download-001');
  assert.equal(filenameFromUrl('https://example.com/', 1), 'download-002');
});

test('filenameFromUrl rejects non-http URL protocols', () => {
  const urls = [
    'ftp://example.com/file.bin',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/plain,hello',
    'mailto:user@example.com'
  ];
  for (const url of urls) {
    assert.throws(() => filenameFromUrl(url, 0), /Unsupported URL protocol/, url);
  }
});

test('filenameFromUrl rejects malformed URLs', () => {
  assert.throws(() => filenameFromUrl('not a url', 0), /invalid URL/);
  assert.throws(() => filenameFromUrl('https://example.com/%E0%A4%A', 0), /invalid URL/);
});
