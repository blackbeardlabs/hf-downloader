const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-queue-shutdown-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, createJob, addFile, getJob, listFiles } = require('../db');
const { DownloadQueue } = require('../queue');
const { defaultDownloadPolicy } = require('../settings');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function writeFakeAria2(dir, { ignoreSigterm }) {
  const pidFile = path.join(dir, 'aria2c.pid');
  const termFile = path.join(dir, 'aria2c.sigterm');
  const scriptPath = path.join(dir, 'aria2c');
  fs.writeFileSync(scriptPath, `#!/usr/bin/env node
const fs = require('fs');
const pidFile = ${JSON.stringify(pidFile)};
const termFile = ${JSON.stringify(termFile)};
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  fs.writeFileSync(pidFile, String(process.pid));
  process.on('SIGTERM', () => {
    fs.writeFileSync(termFile, 'received');
    ${ignoreSigterm ? '' : 'process.exit(0);'}
  });
  setInterval(() => {}, 1000);
});
`, { mode: 0o755 });
  return { scriptPath, pidFile, termFile };
}

async function waitForFile(filePath, timeoutMs = 10000) {
  const started = Date.now();
  while (!fs.existsSync(filePath)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for ${filePath}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function createActiveQueue(workDir, scriptPath) {
  const job = createJob({
    type: 'url_list',
    name: 'shutdown-test',
    targetDir: path.join(workDir, 'downloads')
  });
  addFile({
    jobId: job.id,
    url: 'https://example.com/model.gguf',
    relativePath: 'model.gguf',
    outputDir: path.join(workDir, 'downloads'),
    outputName: 'model.gguf'
  });
  const queue = new DownloadQueue({
    aria2Binary: scriptPath,
    getToken: () => '',
    lowestSpeedLimit: '50K',
    timeout: 5,
    retryWait: 1,
    getPolicy: () => defaultDownloadPolicy
  });
  queue.startJob(job.id);
  return { job, queue };
}

test('shutdown sends SIGTERM and marks interrupted work paused', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-shutdown-'));
  const fake = writeFakeAria2(workDir, { ignoreSigterm: false });
  let queue;
  try {
    const started = createActiveQueue(workDir, fake.scriptPath);
    queue = started.queue;
    const { job } = started;
    await waitForFile(fake.pidFile);
    const pid = Number(fs.readFileSync(fake.pidFile, 'utf8'));

    await queue.shutdown(2000);

    assert.equal(fs.existsSync(fake.termFile), true);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
    const finalJob = getJob(job.id);
    assert.equal(finalJob.status, 'paused');
    assert.match(finalJob.error, /Server shut down while job was running/);
    const [file] = listFiles(job.id);
    assert.equal(file.status, 'paused');
  } finally {
    if (queue?.active) await queue.shutdown(50).catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('shutdown escalates to SIGKILL when aria2c ignores SIGTERM', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-shutdown-'));
  const fake = writeFakeAria2(workDir, { ignoreSigterm: true });
  let queue;
  try {
    const started = createActiveQueue(workDir, fake.scriptPath);
    queue = started.queue;
    const { job } = started;
    await waitForFile(fake.pidFile);
    const pid = Number(fs.readFileSync(fake.pidFile, 'utf8'));

    const startedAt = Date.now();
    await queue.shutdown(150);
    const elapsed = Date.now() - startedAt;

    assert.equal(fs.existsSync(fake.termFile), true);
    assert.equal(elapsed >= 100, true);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
    assert.equal(getJob(job.id).status, 'paused');
    assert.equal(listFiles(job.id)[0].status, 'paused');
  } finally {
    if (queue?.active) await queue.shutdown(50).catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
