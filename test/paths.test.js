const os = require('os');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  assertSafeTargetDir,
  safeRelativePath,
  splitOutput,
  filenameFromUrl
} = require('../paths');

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

test('safeRelativePath normalizes safe paths and rejects traversal', () => {
  assert.equal(safeRelativePath('a/../b/c.gguf'), 'b/c.gguf');
  for (const input of ['', '..', '../evil', '/etc/passwd', 'a\0b']) {
    assert.throws(() => safeRelativePath(input), /relative path|invalid|unsafe/);
  }
});

test('assertSafeTargetDir requires an absolute clean path', () => {
  const dir = path.join(os.tmpdir(), 'hf-paths-target');
  assert.equal(assertSafeTargetDir(dir), path.resolve(dir));
  assert.throws(() => assertSafeTargetDir('relative/path'), /absolute/);
  assert.throws(() => assertSafeTargetDir(''), /required/);
  assert.throws(() => assertSafeTargetDir(`${dir}\0bad`), /invalid characters/);
});

test('splitOutput derives output directories and rejects escaped paths', () => {
  const target = path.join(os.tmpdir(), 'hf-paths-output');
  const output = splitOutput(target, 'subdir/file.gguf');
  assert.equal(output.relativePath, 'subdir/file.gguf');
  assert.equal(output.outputDir, path.join(target, 'subdir'));
  assert.equal(output.outputName, 'file.gguf');
  assert.throws(() => splitOutput(target, '../file.gguf'), /unsafe relative path/);
});
