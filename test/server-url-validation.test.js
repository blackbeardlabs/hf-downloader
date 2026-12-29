const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-url-validation-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');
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

function requestJson({ method = 'GET', requestPath, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: `127.0.0.1:${port}` };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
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

test('rejects non-http download URLs before creating a job or target directory', async () => {
  const targetDir = path.join(dataDir, 'rejected-downloads');
  const res = await requestJson({
    method: 'POST',
    requestPath: '/api/jobs',
    body: {
      type: 'url_list',
      urls: ['ftp://example.com/file.bin'],
      targetDir
    }
  });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /Unsupported URL protocol/);
  assert.equal(fs.existsSync(targetDir), false);
  const jobs = await requestJson({ requestPath: '/api/jobs' });
  assert.deepEqual(jobs.json.jobs, []);
});

test('accepts http and https download URLs', async () => {
  const targetDir = path.join(dataDir, 'accepted-downloads');
  const res = await requestJson({
    method: 'POST',
    requestPath: '/api/jobs',
    body: {
      type: 'url_list',
      urls: ['https://example.com/model.gguf', 'http://example.com/config.json'],
      targetDir
    }
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.job.total_files, 2);
});

test('upstream Hugging Face failures return 502', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error('network down');
  };
  try {
    const res = await requestJson({
      method: 'POST',
      requestPath: '/api/hf/files',
      body: { repoId: 'owner/repo' }
    });
    assert.equal(res.status, 502);
    assert.match(res.json.error, /Hugging Face request failed/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('rejects invalid Hugging Face repo IDs before creating an import directory', async () => {
  const targetDir = path.join(dataDir, 'rejected-hf');
  const res = await requestJson({
    method: 'POST',
    requestPath: '/api/hf/import',
    body: {
      repoId: 'owner/repo/extra',
      targetDir
    }
  });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /owner\/repo-name/);
  assert.equal(fs.existsSync(targetDir), false);
});
