const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-host-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');
const { startServer } = require('../server');

let handle;
let port;

function request({ method = 'GET', path: requestPath = '/api/health', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: requestPath,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...headers
      }
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  handle = startServer({ port: 0, log: false });
  if (!handle.server.listening) await once(handle.server, 'listening');
  port = handle.server.address().port;
});

after(async () => {
  await new Promise((resolve) => handle.server.close(resolve));
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('server binds to the IPv4 loopback address by default', () => {
  assert.equal(handle.server.address().address, '127.0.0.1');
});

test('allows requests with localhost and 127.0.0.1 Host headers', async () => {
  for (const host of [`localhost:${port}`, `127.0.0.1:${port}`]) {
    const res = await request({ headers: { Host: host } });
    assert.equal(res.status, 200, host);
  }
});

test('rejects requests with non-localhost Host headers', async () => {
  const hosts = [
    'evil.example',
    `evil.example:${port}`,
    `localhost.evil.example:${port}`,
    `127.0.0.1.evil.example:${port}`,
    `192.168.1.20:${port}`,
    `127.0.0.2:${port}`,
    `localhost:99999`
  ];
  for (const host of hosts) {
    const res = await request({ headers: { Host: host } });
    assert.equal(res.status, 403, host);
  }
});

test('allows requests without an Origin header', async () => {
  const res = await request();
  assert.equal(res.status, 200);
});

test('allows same-origin requests', async () => {
  for (const host of [`localhost:${port}`, `127.0.0.1:${port}`]) {
    const res = await request({
      headers: {
        Host: host,
        Origin: `http://${host}`
      }
    });
    assert.equal(res.status, 200, host);
  }
});

test('rejects cross-origin Origin headers', async () => {
  const origins = [
    'https://evil.example',
    'http://evil.example',
    'http://localhost:1',
    'https://localhost:' + port,
    `http://127.0.0.1:${port + 1}`,
    'null'
  ];
  for (const origin of origins) {
    const res = await request({ headers: { Origin: origin } });
    assert.equal(res.status, 403, origin);
  }
});

test('rejects cross-origin bodyless POST requests before route handlers run', async () => {
  const res = await request({
    method: 'POST',
    path: '/api/models/scan',
    headers: { Origin: 'https://evil.example' }
  });
  assert.equal(res.status, 403);
});
