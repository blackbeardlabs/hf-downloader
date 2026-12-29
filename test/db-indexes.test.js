const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-db-indexes-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('creates queue and model indexes and configures busy_timeout', () => {
  const indexes = new Set(
    db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'index' AND name NOT LIKE 'sqlite_%'
    `).all().map((row) => row.name)
  );
  assert.equal(indexes.has('idx_files_job_status'), true);
  assert.equal(indexes.has('idx_jobs_status'), true);
  assert.equal(indexes.has('idx_model_index_ignored_domain_format'), true);

  const columns = (name) => db.prepare(`PRAGMA index_info('${name}')`).all().map((row) => row.name);
  assert.deepEqual(columns('idx_files_job_status'), ['job_id', 'status']);
  assert.deepEqual(columns('idx_jobs_status'), ['status']);
  assert.deepEqual(columns('idx_model_index_ignored_domain_format'), ['ignored', 'domain', 'format']);
  assert.equal(db.pragma('busy_timeout', { simple: true }), 5000);
});
