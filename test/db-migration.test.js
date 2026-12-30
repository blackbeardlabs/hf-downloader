const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const { initDb } = require('../db');

const tempDirs = [];

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test('initDb creates isolated databases at the current schema version', () => {
  const storeA = initDb(tempDir('hf-downloader-db-a-'));
  const storeB = initDb(tempDir('hf-downloader-db-b-'));
  try {
    assert.notEqual(storeA.db, storeB.db);
    assert.equal(storeA.db.pragma('user_version', { simple: true }), 2);
    assert.equal(storeB.db.pragma('user_version', { simple: true }), 2);

    storeA.setSetting('sample', { value: 1 });
    assert.deepEqual(storeA.getSetting('sample'), { value: 1 });
    assert.equal(storeB.getSetting('sample'), null);
    assert.equal(storeA.db.pragma('busy_timeout', { simple: true }), 5000);

    const job = storeA.createJob({ type: 'url_list', name: 'schema', targetDir: '/tmp' });
    storeA.addFile({
      jobId: job.id,
      url: 'https://example.com/a',
      relativePath: 'a',
      outputDir: '/tmp',
      outputName: 'a',
      size: 10,
      sha256: 'abc123'
    });
    assert.equal(storeA.listFiles(job.id)[0].sha256, 'abc123');
  } finally {
    storeA.db.close();
    storeB.db.close();
  }
});

test('initDb migrates legacy databases and records the schema version', () => {
  const dir = tempDir('hf-downloader-db-legacy-');
  const legacy = new Database(path.join(dir, 'app.db'));
  legacy.exec(`
    CREATE TABLE jobs (
      id INTEGER PRIMARY KEY, type TEXT, name TEXT, status TEXT,
      target_dir TEXT, created_at TEXT, updated_at TEXT, error TEXT
    );
    INSERT INTO jobs (id, name, status) VALUES (1, 'legacy', 'paused');
    CREATE TABLE model_index (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      root_dir TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      format TEXT NOT NULL,
      domain TEXT NOT NULL,
      architecture TEXT,
      creator TEXT,
      base_model TEXT,
      finetune TEXT,
      quant TEXT,
      params TEXT,
      precision TEXT,
      context_length INTEGER,
      size_bytes INTEGER DEFAULT 0,
      modified_at TEXT,
      metadata_json TEXT,
      scanned_at TEXT NOT NULL
    );
  `);
  legacy.close();

  const store = initDb(dir);
  try {
    assert.equal(store.db.pragma('user_version', { simple: true }), 2);
    assert.equal(store.getJob(1).name, 'legacy');
    assert.equal(store.getJob(1).host_id, null);
    assert.ok(store.getLocalHost());
    const jobColumns = store.db.pragma('table_info(jobs)').map((column) => column.name);
    assert.equal(jobColumns.includes('host_id'), true);
    const modelColumns = store.db.pragma('table_info(model_index)').map((column) => column.name);
    assert.equal(modelColumns.includes('ignored'), true);
    const fileColumns = store.db.pragma('table_info(files)').map((column) => column.name);
    assert.equal(fileColumns.includes('sha256'), true);
  } finally {
    store.db.close();
  }
});
