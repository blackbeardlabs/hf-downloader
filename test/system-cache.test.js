const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-system-cache-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');
const { checkAria2, getAria2Binary } = require('../system');
const { startServer } = require('../server');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function writeFakeAria2(dir, version) {
  const scriptPath = path.join(dir, 'aria2c');
  fs.writeFileSync(scriptPath, `#!/bin/sh\necho "aria2 version ${version}"\n`, { mode: 0o755 });
  return scriptPath;
}

function requestJson(port, requestPath) {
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

test('checkAria2 caches detection until explicitly refreshed', { skip: process.platform === 'win32' }, () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-aria2-cache-'));
  const originalPath = process.env.PATH;
  try {
    const fakePath = writeFakeAria2(binDir, '1.0.0');
    process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;

    const first = checkAria2({ refresh: true });
    assert.equal(first.installed, true);
    assert.equal(first.path, fakePath);
    assert.match(first.version, /1\.0\.0/);

    writeFakeAria2(binDir, '2.0.0');
    const cached = checkAria2();
    assert.match(cached.version, /1\.0\.0/);

    const refreshed = checkAria2({ refresh: true });
    assert.match(refreshed.version, /2\.0\.0/);
    assert.match(checkAria2().version, /2\.0\.0/);
  } finally {
    process.env.PATH = originalPath;
    checkAria2({ refresh: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('getAria2Binary clears a stale cached path when the binary disappears', { skip: process.platform === 'win32' }, () => {
  const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-aria2-old-'));
  const newDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-aria2-new-'));
  const originalPath = process.env.PATH;
  try {
    const firstPath = writeFakeAria2(oldDir, '1.0.0');
    process.env.PATH = `${oldDir}${path.delimiter}${originalPath}`;
    assert.equal(checkAria2({ refresh: true }).path, firstPath);
    assert.equal(getAria2Binary(), firstPath);

    fs.rmSync(firstPath);
    const secondPath = writeFakeAria2(newDir, '2.0.0');
    process.env.PATH = `${newDir}${path.delimiter}${originalPath}`;

    assert.equal(getAria2Binary(), secondPath);
    const refreshed = checkAria2();
    assert.equal(refreshed.path, secondPath);
    assert.match(refreshed.version, /2\.0\.0/);
  } finally {
    process.env.PATH = originalPath;
    checkAria2({ refresh: true });
    fs.rmSync(oldDir, { recursive: true, force: true });
    fs.rmSync(newDir, { recursive: true, force: true });
  }
});

test('GET /api/system/aria2?refresh=1 refreshes the cached aria2 status', { skip: process.platform === 'win32' }, async () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-aria2-refresh-'));
  const originalPath = process.env.PATH;
  let server;
  try {
    writeFakeAria2(binDir, '1.0.0');
    process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;
    checkAria2({ refresh: true });

    const handle = startServer({ port: 0, log: false });
    server = handle.server;
    if (!server.listening) await once(server, 'listening');
    const port = server.address().port;

    writeFakeAria2(binDir, '2.0.0');

    const cached = await requestJson(port, '/api/system/aria2');
    assert.equal(cached.status, 200);
    assert.match(cached.json.version, /1\.0\.0/);

    const refreshed = await requestJson(port, '/api/system/aria2?refresh=1');
    assert.equal(refreshed.status, 200);
    assert.match(refreshed.json.version, /2\.0\.0/);

    const health = await requestJson(port, '/api/health');
    assert.equal(health.status, 200);
    assert.match(health.json.aria2c.version, /2\.0\.0/);
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    process.env.PATH = originalPath;
    checkAria2({ refresh: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});
