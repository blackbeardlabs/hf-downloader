const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-readme-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, upsertModel } = require('../db');
const { startServer, shutdownServer } = require('../server');

const modelsRoot = path.join(dataDir, 'models');
let handle;
let port;

before(async () => {
  handle = startServer({ port: 0, log: false });
  if (!handle.server.listening) await once(handle.server, 'listening');
  port = handle.server.address().port;
});

after(async () => {
  if (handle) await shutdownServer(handle);
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function requestJson(requestPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: requestPath,
      headers: { Host: `127.0.0.1:${port}` }
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(body) });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function addModel(modelPath, name, rootDir = modelsRoot) {
  upsertModel({
    rootDir,
    path: modelPath,
    name,
    format: 'gguf',
    domain: 'llm',
    sizeBytes: 0,
    ignored: false
  });
  return db.prepare('SELECT id FROM model_index WHERE path = ?').get(modelPath).id;
}

test('top-level model files only use a README directly inside the model root', async () => {
  const otherDir = path.join(modelsRoot, 'other-model');
  fs.mkdirSync(otherDir, { recursive: true });
  fs.writeFileSync(path.join(otherDir, 'README.md'), '# Other model');
  const topModelPath = path.join(modelsRoot, 'top.gguf');
  fs.writeFileSync(topModelPath, '');
  const topModelId = addModel(topModelPath, 'top');

  const missing = await requestJson(`/api/models/${topModelId}/readme`);
  assert.equal(missing.status, 404);

  fs.writeFileSync(path.join(modelsRoot, 'README.md'), '# Models root');
  const direct = await requestJson(`/api/models/${topModelId}/readme`);
  assert.equal(direct.status, 200);
  assert.equal(direct.json.content, '# Models root');
});

test('nested model files search only their own model directory', async () => {
  const repoDir = path.join(modelsRoot, 'owner', 'repo');
  fs.mkdirSync(path.join(repoDir, 'subfolder'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Repo readme');
  const nestedModelPath = path.join(repoDir, 'subfolder', 'nested.gguf');
  fs.writeFileSync(nestedModelPath, '');
  const nestedModelId = addModel(nestedModelPath, 'nested');

  const found = await requestJson(`/api/models/${nestedModelId}/readme`);
  assert.equal(found.status, 200);
  assert.equal(found.json.content, '# Repo readme');

  const otherDir = path.join(modelsRoot, 'owner', 'different-repo');
  fs.mkdirSync(otherDir, { recursive: true });
  fs.writeFileSync(path.join(otherDir, 'README.md'), '# Sibling readme');
  const siblingDir = path.join(modelsRoot, 'owner', 'no-readme');
  fs.mkdirSync(siblingDir, { recursive: true });
  const siblingModelPath = path.join(siblingDir, 'model.gguf');
  fs.writeFileSync(siblingModelPath, '');
  const siblingModelId = addModel(siblingModelPath, 'no-readme');

  const missing = await requestJson(`/api/models/${siblingModelId}/readme`);
  assert.equal(missing.status, 404);
});
