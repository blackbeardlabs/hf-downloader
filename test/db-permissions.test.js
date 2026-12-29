const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-db-mode-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('creates the SQLite database and WAL files with owner-only permissions', { skip: process.platform === 'win32' }, () => {
  const dbPath = path.join(dataDir, 'app.db');
  assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
  for (const suffix of ['-wal', '-shm']) {
    const filePath = `${dbPath}${suffix}`;
    if (fs.existsSync(filePath)) {
      assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    }
  }
});
