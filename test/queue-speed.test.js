const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-queue-speed-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, createJob, addFile, listFiles } = require('../db');
const { DownloadQueue } = require('../queue');
const { defaultDownloadPolicy } = require('../settings');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function writeFakeAria2(dir) {
  const scriptPath = path.join(dir, 'aria2c');
  fs.writeFileSync(scriptPath, `#!/usr/bin/env node
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  process.stdout.write('[#1] 10% [10MiB/100MiB(10%) CN:1 DL:5MiB/s ETA:10s\\n');
  setTimeout(() => {
    process.stdout.write('[#1] 10% [10MiB/100MiB(10%) CN:1 DL:0B ETA:10s\\n');
  }, 150);
});
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  return scriptPath;
}

async function waitFor(condition, timeoutMs = 10000) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('stalled DL:0B progress replaces the previous non-zero speed', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-speed-'));
  const scriptPath = writeFakeAria2(workDir);
  let queue;
  try {
    const job = createJob({
      type: 'url_list',
      name: 'stall-test',
      targetDir: path.join(workDir, 'downloads')
    });
    addFile({
      jobId: job.id,
      url: 'https://example.com/model.gguf',
      relativePath: 'model.gguf',
      outputDir: path.join(workDir, 'downloads'),
      outputName: 'model.gguf'
    });
    queue = new DownloadQueue({
      aria2Binary: scriptPath,
      getToken: () => '',
      lowestSpeedLimit: '50K',
      timeout: 5,
      retryWait: 1,
      getPolicy: () => defaultDownloadPolicy
    });
    queue.startJob(job.id);
    const fileId = listFiles(job.id)[0].id;

    await waitFor(() => queue.speedForFile(fileId) === 5 * 1024 * 1024);
    assert.equal(queue.speedForJob(job.id), 5 * 1024 * 1024);

    await waitFor(() => queue.speedForFile(fileId) === 0);
    assert.equal(queue.speedForJob(job.id), 0);
  } finally {
    await queue?.shutdown(500).catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
