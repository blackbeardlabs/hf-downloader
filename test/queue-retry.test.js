const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-queue-retry-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, createJob, addFile, getJob, listFiles } = require('../db');
const { DownloadQueue, retryDelayForAttempt } = require('../queue');
const { defaultDownloadPolicy } = require('../settings');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function writeFailingAria2(dir, { exitCode = 2, stderr = 'network problem' } = {}) {
  const countFile = path.join(dir, 'attempts.txt');
  const scriptPath = path.join(dir, 'aria2c');
  fs.writeFileSync(scriptPath, `#!/usr/bin/env node
const fs = require('fs');
const countFile = ${JSON.stringify(countFile)};
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let count = 0;
  try { count = Number(fs.readFileSync(countFile, 'utf8')) || 0; } catch {}
  fs.writeFileSync(countFile, String(count + 1));
  process.stderr.write(${JSON.stringify(stderr)});
  process.exit(${Number(exitCode)});
});
`, { mode: 0o755 });
  return {
    scriptPath,
    readAttempts() {
      try {
        return Number(fs.readFileSync(countFile, 'utf8')) || 0;
      } catch {
        return 0;
      }
    }
  };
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createQueueWithJob(workDir, aria2Binary, overrides = {}) {
  const job = createJob({
    type: 'url_list',
    name: 'retry-test',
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
    aria2Binary,
    getToken: () => '',
    lowestSpeedLimit: '50K',
    timeout: 5,
    retryWait: 1,
    getPolicy: () => defaultDownloadPolicy,
    ...overrides
  });
  queue.startJob(job.id);
  return { job, queue };
}

test('retry backoff doubles and respects the maximum delay', () => {
  const options = { retryBackoffMs: 5000, retryMaxBackoffMs: 60000 };
  const delays = [1, 2, 3, 4, 5, 6].map((attempt) => retryDelayForAttempt(attempt, options));
  assert.deepEqual(delays, [5000, 10000, 20000, 40000, 60000, 60000]);
});

test('terminal aria2 failures fail the job without retrying', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-retry-'));
  const fake = writeFailingAria2(workDir, { exitCode: 9, stderr: 'not enough disk space' });
  let queue;
  try {
    const started = createQueueWithJob(workDir, fake.scriptPath, {
      maxRetries: 3,
      retryBackoffMs: 1000,
      retryMaxBackoffMs: 1000
    });
    queue = started.queue;
    await waitFor(() => getJob(started.job.id).status === 'failed');

    assert.equal(fake.readAttempts(), 1);
    assert.match(getJob(started.job.id).error, /Not enough disk space/);
    assert.equal(listFiles(started.job.id)[0].status, 'failed');
    assert.equal(queue.retryTimer, null);
  } finally {
    await queue?.shutdown().catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('missing aria2c binary fails the job without retrying', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-retry-'));
  let queue;
  try {
    const started = createQueueWithJob(workDir, path.join(workDir, 'missing-aria2c'), {
      maxRetries: 3,
      retryBackoffMs: 1000,
      retryMaxBackoffMs: 1000
    });
    queue = started.queue;
    await waitFor(() => getJob(started.job.id).status === 'failed');

    assert.equal(listFiles(started.job.id)[0].status, 'failed');
    assert.equal(queue.retryTimer, null);
  } finally {
    await queue?.shutdown().catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('retryable failures stop after the configured retry limit', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-retry-'));
  const fake = writeFailingAria2(workDir, { exitCode: 2, stderr: 'network problem' });
  let queue;
  try {
    const started = createQueueWithJob(workDir, fake.scriptPath, {
      maxRetries: 2,
      retryBackoffMs: 10,
      retryMaxBackoffMs: 20
    });
    queue = started.queue;
    await waitFor(() => getJob(started.job.id).status === 'failed');

    assert.equal(fake.readAttempts(), 3);
    assert.match(getJob(started.job.id).error, /Download failed after 3 attempts \(retry limit: 2\)/);
    const [file] = listFiles(started.job.id);
    assert.equal(file.status, 'failed');
    assert.equal(file.attempts, 3);
    assert.equal(queue.retryTimer, null);
  } finally {
    await queue?.shutdown().catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('retryable failures schedule a backoff timer before retrying', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-retry-'));
  const fake = writeFailingAria2(workDir, { exitCode: 2, stderr: 'network problem' });
  let queue;
  try {
    const started = createQueueWithJob(workDir, fake.scriptPath, {
      maxRetries: 10,
      retryBackoffMs: 500,
      retryMaxBackoffMs: 1000
    });
    queue = started.queue;
    await waitFor(() => {
      const [file] = listFiles(started.job.id);
      return file.status === 'queued' && file.last_error === 'network problem';
    });

    assert.equal(fake.readAttempts(), 1);
    assert.notEqual(queue.retryTimer, null);
    await sleep(40);
    assert.equal(fake.readAttempts(), 1);
  } finally {
    await queue?.shutdown().catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
