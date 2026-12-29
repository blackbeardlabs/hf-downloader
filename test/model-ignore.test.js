const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-model-ignore-'));
const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-model-root-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, listModels } = require('../db');
const { scanModelRoots, getScanStatus } = require('../modelIndexer');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(rootDir, { recursive: true, force: true });
});

async function waitForScan() {
  const started = Date.now();
  while (getScanStatus().running) {
    if (Date.now() - started > 10000) {
      throw new Error('Timed out waiting for model scan');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const status = getScanStatus();
  if (status.error) throw new Error(status.error);
  return status;
}

test('rescans preserve manually ignored models', async () => {
  const modelDir = path.join(rootDir, 'org');
  fs.mkdirSync(modelDir, { recursive: true });
  const modelPath = path.join(modelDir, 'my-model.gguf');
  const autoIgnoredPath = path.join(modelDir, 'mmproj-extra.gguf');
  fs.writeFileSync(modelPath, '');
  fs.writeFileSync(autoIgnoredPath, '');

  scanModelRoots([rootDir]);
  await waitForScan();

  let row = db.prepare('SELECT * FROM model_index WHERE path = ?').get(modelPath);
  assert.ok(row);
  assert.equal(row.ignored, 0);

  const autoIgnoredRow = db.prepare('SELECT * FROM model_index WHERE path = ?').get(autoIgnoredPath);
  assert.ok(autoIgnoredRow);
  assert.equal(autoIgnoredRow.ignored, 1);

  db.prepare('UPDATE model_index SET ignored = 1 WHERE id = ?').run(row.id);

  scanModelRoots([rootDir]);
  await waitForScan();

  row = db.prepare('SELECT * FROM model_index WHERE path = ?').get(modelPath);
  assert.equal(row.ignored, 1);
  assert.equal(listModels({}).some((model) => model.path === modelPath), false);
  assert.equal(listModels({ onlyIgnored: true }).some((model) => model.path === modelPath), true);

  const autoIgnoredAfter = db.prepare('SELECT * FROM model_index WHERE path = ?').get(autoIgnoredPath);
  assert.equal(autoIgnoredAfter.ignored, 1);
});
