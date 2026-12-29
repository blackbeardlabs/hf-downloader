const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-queue-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');
const { resolveReportedFileSize } = require('../queue');

after(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('preserves exact known file size instead of overwriting with rounded aria2c totals', () => {
  const exactSize = 36097230048;
  const roundedDown = 33 * 1024 * 1024 * 1024; // 35433480192 ("33GiB")
  const roundedUp = 34 * 1024 * 1024 * 1024;   // 36507222016 ("34GiB")

  assert.equal(resolveReportedFileSize(exactSize, roundedDown), null);
  assert.equal(resolveReportedFileSize(exactSize, roundedUp), null);
});

test('populates unknown file sizes from aria2c progress', () => {
  assert.equal(resolveReportedFileSize(null, 104857600), 104857600);
  assert.equal(resolveReportedFileSize(0, 104857600), 104857600);
});

test('replaces tiny placeholder sizes with larger aria2c reported totals', () => {
  assert.equal(resolveReportedFileSize(134, 104857600), 104857600);
  assert.equal(resolveReportedFileSize(1024, 2048), 2048);
  assert.equal(resolveReportedFileSize(512, 256), null);
});

test('ignores invalid or non-positive reported sizes', () => {
  assert.equal(resolveReportedFileSize(null, 0), null);
  assert.equal(resolveReportedFileSize(null, -100), null);
  assert.equal(resolveReportedFileSize(null, Number.NaN), null);
});
