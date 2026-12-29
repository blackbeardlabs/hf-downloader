const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-models-list-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, upsertModel, countModels } = require('../db');
const { startServer, shutdownServer } = require('../server');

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

function addModel({ name, modelPath, format, domain, ignored = false, metadata = {} }) {
  upsertModel({
    rootDir: path.join(dataDir, 'models'),
    path: modelPath,
    name,
    format,
    domain,
    metadata,
    ignored
  });
  return db.prepare('SELECT id FROM model_index WHERE path = ?').get(modelPath).id;
}

test('GET /api/models uses a filtered list query and a separate count query', async () => {
  const fluxId = addModel({
    name: 'Flux Image',
    modelPath: path.join(dataDir, 'models', 'flux.gguf'),
    format: 'gguf',
    domain: 'image',
    metadata: { marker: 'flux' }
  });
  addModel({
    name: 'Llama LLM',
    modelPath: path.join(dataDir, 'models', 'llama.gguf'),
    format: 'gguf',
    domain: 'llm',
    metadata: { marker: 'llama' }
  });
  addModel({
    name: 'SDXL VAE',
    modelPath: path.join(dataDir, 'models', 'sdxl-vae.safetensors'),
    format: 'safetensors',
    domain: 'vae',
    ignored: true,
    metadata: { marker: 'vae' }
  });
  addModel({
    name: 'SDXL Pipeline',
    modelPath: path.join(dataDir, 'models', 'sdxl-pipeline'),
    format: 'diffusers',
    domain: 'image',
    metadata: { marker: 'sdxl' }
  });

  assert.equal(countModels(), 3);
  assert.equal(countModels({ domain: 'image' }), 2);
  assert.equal(countModels({ format: 'gguf' }), 2);
  assert.equal(countModels({ onlyIgnored: true }), 1);

  const all = await requestJson('/api/models');
  assert.equal(all.status, 200);
  assert.equal(all.json.total, 3);
  assert.equal(all.json.models.length, 3);
  assert.ok(all.json.models.every((model) => !Object.hasOwn(model, 'metadata_json')));

  const images = await requestJson('/api/models?domain=image');
  assert.equal(images.status, 200);
  assert.equal(images.json.total, 3);
  assert.equal(images.json.models.length, 2);

  const filtered = await requestJson('/api/models?format=gguf&search=llama');
  assert.equal(filtered.status, 200);
  assert.equal(filtered.json.total, 3);
  assert.equal(filtered.json.models.length, 1);
  assert.equal(filtered.json.models[0].name, 'Llama LLM');
  assert.equal(Object.hasOwn(filtered.json.models[0], 'metadata_json'), false);

  const ignored = await requestJson('/api/models?onlyIgnored=true');
  assert.equal(ignored.status, 200);
  assert.equal(ignored.json.total, 3);
  assert.equal(ignored.json.models.length, 1);
  assert.equal(ignored.json.models[0].name, 'SDXL VAE');

  const detail = await requestJson(`/api/models/${fluxId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.model.name, 'Flux Image');
  assert.deepEqual(JSON.parse(detail.json.model.metadata_json), { marker: 'flux' });
});
