const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { notFound } = require('./errors');

const DEFAULT_DATA_DIR = process.env.HF_DOWNLOADER_DATA_DIR || path.join(__dirname, 'data');

function tightenDatabasePermissions(dbPath) {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      fs.chmodSync(file, 0o600);
    } catch {}
  }
}

const MIGRATIONS = [
  (db) => {
    db.exec(`
CREATE TABLE IF NOT EXISTS hosts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL DEFAULT 'ssh' CHECK (kind IN ('local', 'ssh')),
  ssh_host TEXT,
  ssh_port INTEGER NOT NULL DEFAULT 22,
  ssh_user TEXT,
  ssh_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS single_local_host ON hosts(kind) WHERE kind = 'local';
CREATE TRIGGER IF NOT EXISTS protect_local_delete BEFORE DELETE ON hosts
WHEN OLD.kind = 'local'
BEGIN SELECT RAISE(ABORT, 'Cannot delete the local host'); END;
CREATE TRIGGER IF NOT EXISTS protect_local_update BEFORE UPDATE ON hosts
WHEN OLD.kind = 'local'
BEGIN SELECT RAISE(ABORT, 'Cannot modify the local host'); END;

INSERT INTO hosts (name, kind)
SELECT 'This machine', 'local' WHERE NOT EXISTS (SELECT 1 FROM hosts WHERE kind = 'local');

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  target_dir TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT
);

CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  output_dir TEXT NOT NULL,
  output_name TEXT NOT NULL,
  size INTEGER,
  downloaded INTEGER DEFAULT 0,
  status TEXT NOT NULL,
  attempts INTEGER DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_index (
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
  scanned_at TEXT NOT NULL,
  ignored INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_files_job_status ON files(job_id, status);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
`);
    const jobColumns = db.pragma('table_info(jobs)');
    if (!jobColumns.some((column) => column.name === 'host_id')) {
      db.exec('ALTER TABLE jobs ADD COLUMN host_id INTEGER REFERENCES hosts(id)');
    }
    const modelColumns = db.pragma('table_info(model_index)');
    if (!modelColumns.some((column) => column.name === 'ignored')) {
      db.exec('ALTER TABLE model_index ADD COLUMN ignored INTEGER DEFAULT 0');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_model_index_ignored_domain_format ON model_index(ignored, domain, format)');
  },
  (db) => {
    const fileColumns = db.pragma('table_info(files)');
    if (!fileColumns.some((column) => column.name === 'sha256')) {
      db.exec('ALTER TABLE files ADD COLUMN sha256 TEXT');
    }
  }
];

function migrateDatabase(db) {
  const currentVersion = Number(db.pragma('user_version', { simple: true })) || 0;
  for (let version = currentVersion; version < MIGRATIONS.length; version += 1) {
    const apply = db.transaction(() => {
      MIGRATIONS[version](db);
      db.pragma(`user_version = ${version + 1}`);
    });
    apply();
  }
}

function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'app.db');
  try {
    const handle = fs.openSync(dbPath, 'a', 0o600);
    fs.closeSync(handle);
  } catch {}
  tightenDatabasePermissions(dbPath);

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrateDatabase(db);
  tightenDatabasePermissions(dbPath);
  return db;
}

function initDb(dataDir = DEFAULT_DATA_DIR) {
  const db = openDatabase(dataDir);

function now() {
  return new Date().toISOString();
}

function resetInterruptedWork() {
  const stamp = now();
  db.prepare(`
    UPDATE files
    SET status = 'queued', updated_at = ?
    WHERE status = 'downloading'
  `).run(stamp);
  db.prepare(`
    UPDATE jobs
    SET status = 'paused', updated_at = ?, error = COALESCE(error, 'Server restarted while job was running')
    WHERE status = 'running'
  `).run(stamp);
  db.prepare(`
    UPDATE files
    SET downloaded = 0, updated_at = ?
    WHERE status != 'completed' AND size IS NOT NULL AND downloaded >= size
  `).run(stamp);
}

function repairLegacyCompletedFileSizes() {
  const rows = db.prepare(`
    SELECT id, output_dir, output_name, size
    FROM files
    WHERE job_id IN (SELECT id FROM jobs WHERE host_id IS NULL OR host_id = (SELECT id FROM hosts WHERE kind = 'local'))
      AND status = 'completed' AND size > 0 AND size <= 1024
  `).all();
  if (!rows.length) return 0;

  const update = db.prepare(`
    UPDATE files
    SET size = ?, downloaded = ?, updated_at = ?
    WHERE id = ?
  `);
  const stamp = now();
  let repaired = 0;
  const apply = db.transaction((items) => {
    for (const row of items) {
      let diskSize = null;
      try {
        const stat = fs.statSync(path.join(row.output_dir, row.output_name));
        if (stat.isFile() && stat.size > row.size) {
          diskSize = stat.size;
        }
      } catch {}
      if (diskSize !== null) {
        update.run(diskSize, diskSize, stamp, row.id);
        repaired += 1;
      }
    }
  });
  apply(rows);
  return repaired;
}

function listHosts() {
  return db.prepare('SELECT * FROM hosts ORDER BY kind, name').all();
}

function getLocalHost() {
  return db.prepare("SELECT * FROM hosts WHERE kind = 'local'").get();
}

function getHost(id) {
  return db.prepare('SELECT * FROM hosts WHERE id = ?').get(id);
}

function createHost({ name, kind = 'ssh', ssh_host = null, ssh_port = 22, ssh_user = '', ssh_key = '' }) {
  const info = db.prepare(`
    INSERT INTO hosts (name, kind, ssh_host, ssh_port, ssh_user, ssh_key)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(name, kind, ssh_host, ssh_port, ssh_user, ssh_key);
  return getHost(info.lastInsertRowid);
}

function updateHost(id, fields) {
  const host = getHost(id);
  if (!host) throw notFound('Host not found');
  db.prepare(`
    UPDATE hosts SET name = @name, kind = @kind, ssh_host = @ssh_host,
      ssh_port = @ssh_port, ssh_user = @ssh_user, ssh_key = @ssh_key
    WHERE id = @id
  `).run({ ...host, ...fields, id });
  return getHost(id);
}

function deleteHost(id) {
  return db.prepare('DELETE FROM hosts WHERE id = ?').run(id);
}

function createJob({ type, name, targetDir, host_id = getLocalHost().id }) {
  const stamp = now();
  const info = db.prepare(`
    INSERT INTO jobs (type, name, status, target_dir, created_at, updated_at, host_id)
    VALUES (?, ?, 'queued', ?, ?, ?, ?)
  `).run(type, name, targetDir, stamp, stamp, host_id);
  return getJob(info.lastInsertRowid);
}

function addFile(file) {
  const stamp = now();
  const info = db.prepare(`
    INSERT INTO files (
      job_id, url, relative_path, output_dir, output_name, size, sha256, downloaded,
      status, attempts, last_error, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'queued', 0, NULL, ?, ?)
  `).run(
    file.jobId,
    file.url,
    file.relativePath,
    file.outputDir,
    file.outputName,
    file.size || null,
    file.sha256 || null,
    stamp,
    stamp
  );
  return info.lastInsertRowid;
}

const hostJoin = `LEFT JOIN hosts h ON h.id = COALESCE(j.host_id, (SELECT id FROM hosts WHERE kind = 'local'))`;

function getJob(id) {
  return db.prepare(`
    SELECT j.*, h.name AS host_name, h.kind AS host_kind FROM jobs j ${hostJoin} WHERE j.id = ?
  `).get(id);
}

function listJobs() {
  return db.prepare(`
    SELECT
      j.*, h.name AS host_name, h.kind AS host_kind,
      COUNT(f.id) AS total_files,
      SUM(CASE WHEN f.status = 'completed' THEN 1 ELSE 0 END) AS completed_files,
      COALESCE(SUM(f.downloaded), 0) AS downloaded_bytes,
      COALESCE(SUM(CASE WHEN f.size IS NOT NULL THEN f.size ELSE 0 END), 0) AS total_bytes,
      SUM(CASE WHEN f.size IS NULL AND f.status NOT IN ('completed', 'skipped') THEN 1 ELSE 0 END) AS unknown_size_files
    FROM jobs j
    ${hostJoin}
    LEFT JOIN files f ON f.job_id = j.id
    GROUP BY j.id
    ORDER BY j.id DESC
  `).all();
}

function getJobWithStats(id) {
  return db.prepare(`
    SELECT
      j.*, h.name AS host_name, h.kind AS host_kind,
      COUNT(f.id) AS total_files,
      SUM(CASE WHEN f.status = 'completed' THEN 1 ELSE 0 END) AS completed_files,
      COALESCE(SUM(f.downloaded), 0) AS downloaded_bytes,
      COALESCE(SUM(CASE WHEN f.size IS NOT NULL THEN f.size ELSE 0 END), 0) AS total_bytes,
      SUM(CASE WHEN f.size IS NULL AND f.status NOT IN ('completed', 'skipped') THEN 1 ELSE 0 END) AS unknown_size_files
    FROM jobs j
    ${hostJoin}
    LEFT JOIN files f ON f.job_id = j.id
    WHERE j.id = ?
    GROUP BY j.id
  `).get(id);
}

function listFiles(jobId) {
  return db.prepare('SELECT * FROM files WHERE job_id = ? ORDER BY id ASC').all(jobId);
}

function nextQueuedFile(jobId) {
  return db.prepare(`
    SELECT * FROM files
    WHERE job_id = ? AND status IN ('queued', 'failed')
    ORDER BY id ASC
    LIMIT 1
  `).get(jobId);
}

function updateJob(id, fields) {
  const allowed = ['status', 'error'];
  const keys = Object.keys(fields).filter((key) => allowed.includes(key));
  if (!keys.length) return getJob(id);
  const assignments = keys.map((key) => `${key} = ?`);
  const values = keys.map((key) => fields[key]);
  values.push(now(), id);
  db.prepare(`UPDATE jobs SET ${assignments.join(', ')}, updated_at = ? WHERE id = ?`).run(...values);
  return getJob(id);
}

function updateFile(id, fields) {
  const allowed = ['status', 'attempts', 'last_error', 'downloaded', 'size'];
  const keys = Object.keys(fields).filter((key) => allowed.includes(key));
  if (!keys.length) return;
  const assignments = keys.map((key) => `${key} = ?`);
  const values = keys.map((key) => fields[key]);
  values.push(now(), id);
  db.prepare(`UPDATE files SET ${assignments.join(', ')}, updated_at = ? WHERE id = ?`).run(...values);
}

function markQueuedFiles(jobId) {
  db.prepare(`
    UPDATE files
    SET status = 'queued',
        last_error = NULL,
        attempts = CASE WHEN status = 'failed' THEN 0 ELSE attempts END,
        updated_at = ?
    WHERE job_id = ? AND status IN ('paused', 'failed')
  `).run(now(), jobId);
}

function hasIncompleteFiles(jobId) {
  const row = db.prepare(`
    SELECT COUNT(*) AS count FROM files
    WHERE job_id = ? AND status NOT IN ('completed', 'skipped')
  `).get(jobId);
  return row.count > 0;
}

function countFiles(jobId) {
  return db.prepare('SELECT COUNT(*) AS count FROM files WHERE job_id = ?').get(jobId).count;
}

function deleteJob(id) {
  return db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
}

function getSetting(key) {
  const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key);
  if (!row) return null;
  return JSON.parse(row.value_json);
}

function setSetting(key, value) {
  db.prepare(`
    INSERT INTO settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value), now());
}

function deleteSetting(key) {
  return db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

function buildModelFilter(filters = {}) {
  const clauses = [];
  const values = [];
  if (filters.domain) {
    clauses.push('domain = ?');
    values.push(filters.domain);
  }
  if (filters.format) {
    clauses.push('format = ?');
    values.push(filters.format);
  }
  if (filters.search) {
    clauses.push(`(
      name LIKE ?
      OR path LIKE ?
      OR architecture LIKE ?
      OR creator LIKE ?
      OR quant LIKE ?
    )`);
    const needle = `%${filters.search}%`;
    values.push(needle, needle, needle, needle, needle);
  }
  if (filters.onlyIgnored) {
    clauses.push('ignored = 1');
  } else if (!filters.includeIgnored) {
    clauses.push('ignored = 0');
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return { where, values };
}

function listModels(filters = {}) {
  const { where, values } = buildModelFilter(filters);
  return db.prepare(`
    SELECT
      id, root_dir, path, name, format, domain, architecture, creator,
      base_model, finetune, quant, params, precision, context_length,
      size_bytes, modified_at, scanned_at, ignored
    FROM model_index
    ${where}
    ORDER BY domain ASC, name ASC, path ASC
  `).all(...values);
}

function countModels(filters = {}) {
  const { where, values } = buildModelFilter(filters);
  return db.prepare(`SELECT COUNT(*) AS count FROM model_index ${where}`).get(...values).count;
}

function getModel(id) {
  return db.prepare('SELECT * FROM model_index WHERE id = ?').get(id);
}

function upsertModel(model) {
  const stamp = model.scannedAt || now();
  db.prepare(`
    INSERT INTO model_index (
      root_dir, path, name, format, domain, architecture, creator, base_model,
      finetune, quant, params, precision, context_length, size_bytes,
      modified_at, metadata_json, scanned_at, ignored
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      root_dir = excluded.root_dir,
      name = excluded.name,
      format = excluded.format,
      domain = excluded.domain,
      architecture = excluded.architecture,
      creator = excluded.creator,
      base_model = excluded.base_model,
      finetune = excluded.finetune,
      quant = excluded.quant,
      params = excluded.params,
      precision = excluded.precision,
      context_length = excluded.context_length,
      size_bytes = excluded.size_bytes,
      modified_at = excluded.modified_at,
      metadata_json = excluded.metadata_json,
      scanned_at = excluded.scanned_at,
      ignored = CASE WHEN excluded.ignored = 1 THEN 1 ELSE model_index.ignored END
  `).run(
    model.rootDir,
    model.path,
    model.name,
    model.format,
    model.domain,
    model.architecture || null,
    model.creator || null,
    model.baseModel || null,
    model.finetune || null,
    model.quant || null,
    model.params || null,
    model.precision || null,
    model.contextLength || null,
    model.sizeBytes || 0,
    model.modifiedAt || null,
    JSON.stringify(model.metadata || {}),
    stamp,
    model.ignored ? 1 : 0
  );
}

function deleteModelsNotScannedAt(stamp) {
  return db.prepare('DELETE FROM model_index WHERE scanned_at != ?').run(stamp);
}

  return {
    db,
    now,
    resetInterruptedWork,
    repairLegacyCompletedFileSizes,
    listHosts,
    getHost,
    getLocalHost,
    createHost,
    updateHost,
    deleteHost,
    createJob,
    addFile,
    getJob,
    listJobs,
    getJobWithStats,
    listFiles,
    nextQueuedFile,
    updateJob,
    updateFile,
    markQueuedFiles,
    hasIncompleteFiles,
    countFiles,
    deleteJob,
    getSetting,
    setSetting,
    deleteSetting,
    listModels,
    countModels,
    getModel,
    upsertModel,
    deleteModelsNotScannedAt,
  };
}

const defaultStore = initDb();

module.exports = {
  initDb,
  ...defaultStore
};
