const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-native-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, upsertModel, createJob, createHost } = require('../db');
const { startServer, shutdownServer, createApp } = require('../server');

const pickCalls = [];
const openCalls = [];
let handle;
let port;

before(async () => {
  handle = startServer({
    port: 0,
    log: false,
    pickDirectory: async (options) => {
      pickCalls.push(options);
      return { path: path.join(dataDir, 'picked') };
    },
    openFolder: async (targetPath) => {
      openCalls.push(targetPath);
    }
  });
  if (!handle.server.listening) await once(handle.server, 'listening');
  port = handle.server.address().port;
});

after(async () => {
  if (handle) await shutdownServer(handle);
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function requestJson(targetPort, { method = 'GET', requestPath, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: `127.0.0.1:${targetPort}` };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({
      host: '127.0.0.1',
      port: targetPort,
      method,
      path: requestPath,
      headers
    }, (res) => {
      let responseBody = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { responseBody += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(responseBody) });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function addModel({ name, modelPath, format }) {
  upsertModel({
    rootDir: path.join(dataDir, 'models'),
    path: modelPath,
    name,
    format,
    domain: 'image',
    sizeBytes: 0,
    ignored: false
  });
  return db.prepare('SELECT id FROM model_index WHERE path = ?').get(modelPath).id;
}

test('pick-directory delegates to the native picker with the supplied options', async () => {
  const res = await requestJson(port, {
    method: 'POST',
    requestPath: '/api/system/pick-directory',
    body: { title: 'Choose a folder', defaultPath: '/tmp/start' }
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.path, path.join(dataDir, 'picked'));
  assert.deepEqual(pickCalls.at(-1), { title: 'Choose a folder', defaultPath: '/tmp/start' });
});

test('open-folder resolves model directories and job target folders', async () => {
  const modelDir = path.join(dataDir, 'models', 'org');
  const ggufPath = path.join(modelDir, 'model.gguf');
  const diffusersPath = path.join(modelDir, 'pipeline');
  const ggufId = addModel({ name: 'GGUF model', modelPath: ggufPath, format: 'gguf' });
  const diffusersId = addModel({ name: 'Diffusers model', modelPath: diffusersPath, format: 'diffusers' });

  const ggufRes = await requestJson(port, {
    method: 'POST',
    requestPath: `/api/models/${ggufId}/open-folder`
  });
  assert.equal(ggufRes.status, 200);
  assert.equal(openCalls.at(-1), modelDir);

  const diffusersRes = await requestJson(port, {
    method: 'POST',
    requestPath: `/api/models/${diffusersId}/open-folder`
  });
  assert.equal(diffusersRes.status, 200);
  assert.equal(openCalls.at(-1), diffusersPath);

  const missing = await requestJson(port, {
    method: 'POST',
    requestPath: '/api/models/999999/open-folder'
  });
  assert.equal(missing.status, 404);

  const targetDir = path.join(dataDir, 'local-downloads');
  const localJob = createJob({ type: 'url_list', name: 'local job', targetDir });
  const jobRes = await requestJson(port, {
    method: 'POST',
    requestPath: `/api/jobs/${localJob.id}/open-folder`
  });
  assert.equal(jobRes.status, 200);
  assert.equal(openCalls.at(-1), targetDir);

  const remote = createHost({ name: 'Remote', ssh_host: 'example.org' });
  const remoteJob = createJob({ type: 'url_list', name: 'remote job', targetDir: '/srv/models', host_id: remote.id });
  const remoteRes = await requestJson(port, {
    method: 'POST',
    requestPath: `/api/jobs/${remoteJob.id}/open-folder`
  });
  assert.equal(remoteRes.status, 400);
  assert.match(remoteRes.json.error, /Remote job folders/);
  assert.equal(openCalls.length, 3);
});

test('native actions report 501 when no Electron bridge is configured', async () => {
  const modelPath = path.join(dataDir, 'models', 'plain', 'model.gguf');
  const modelId = addModel({ name: 'Plain model', modelPath, format: 'gguf' });
  const job = createJob({
    type: 'url_list',
    name: 'plain job',
    targetDir: path.join(dataDir, 'plain-downloads')
  });
  const standalone = http.createServer(createApp({}, {}));
  await new Promise((resolve) => standalone.listen(0, '127.0.0.1', resolve));
  try {
    const standalonePort = standalone.address().port;
    const pick = await requestJson(standalonePort, {
      method: 'POST',
      requestPath: '/api/system/pick-directory',
      body: {}
    });
    assert.equal(pick.status, 501);
    const modelRes = await requestJson(standalonePort, {
      method: 'POST',
      requestPath: `/api/models/${modelId}/open-folder`
    });
    assert.equal(modelRes.status, 501);
    const jobRes = await requestJson(standalonePort, {
      method: 'POST',
      requestPath: `/api/jobs/${job.id}/open-folder`
    });
    assert.equal(jobRes.status, 501);
  } finally {
    await new Promise((resolve) => standalone.close(resolve));
  }
});
