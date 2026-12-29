const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-server-shutdown-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');
const { startServer, shutdownServer } = require('../server');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('shutdownServer closes the HTTP server and SQLite connection once', async () => {
  const handle = startServer({ port: 0, log: false });
  if (!handle.server.listening) await once(handle.server, 'listening');
  assert.equal(db.open, true);

  const first = shutdownServer(handle);
  const second = shutdownServer(handle);
  assert.equal(first, second);
  await first;

  assert.equal(handle.server.listening, false);
  assert.equal(db.open, false);
  await shutdownServer(handle);
});

test('server exits cleanly on SIGTERM', { skip: process.platform === 'win32' }, async () => {
  const childDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-sigterm-'));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: '0', HF_DOWNLOADER_DATA_DIR: childDataDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 10000);
      const onData = (chunk) => {
        output += chunk.toString();
        if (output.includes('listening')) {
          clearTimeout(timer);
          resolve();
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', (chunk) => { output += chunk.toString(); });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`server exited before start: code=${code} signal=${signal} ${output}`));
      });
    });

    const exitPromise = once(child, 'exit');
    child.kill('SIGTERM');
    const [code, signal] = await exitPromise;
    assert.equal(code, 0);
    assert.equal(signal, null);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fs.rmSync(childDataDir, { recursive: true, force: true });
  }
});
