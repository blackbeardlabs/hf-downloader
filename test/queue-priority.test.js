const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-queue-priority-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, createJob, addFile, getJob } = require('../db');
const { DownloadQueue } = require('../queue');
const { defaultDownloadPolicy } = require('../settings');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const PROGRESS_LINE = '[#1] 1% [1.0MiB/100MiB(1%) CN:1 DL:1KiB/s ETA:10s\n';

function writeFakeAria2(dir, mode) {
  const launchFile = path.join(dir, 'launches.txt');
  const scriptPath = path.join(dir, 'aria2c');
  fs.writeFileSync(scriptPath, `#!/usr/bin/env node
const fs = require('fs');
const launchFile = ${JSON.stringify(launchFile)};
const mode = ${JSON.stringify(mode)};
const progressLine = ${JSON.stringify(PROGRESS_LINE)};
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let launches = [];
  try {
    launches = fs.readFileSync(launchFile, 'utf8').split('\\n').filter(Boolean);
  } catch {}
  const launchNumber = launches.length + 1;
  const match = input.match(/^  out=(.+)$/m);
  const name = match ? match[1].trim() : 'unknown';
  fs.appendFileSync(launchFile, name + '\\n');
  if (mode === 'exit') {
    process.exit(0);
  }
  process.on('SIGTERM', () => process.exit(0));
  if (mode === 'progress' && launchNumber === 1) {
    process.stdout.write(progressLine);
    setInterval(() => process.stdout.write(progressLine), 100);
  } else {
    setInterval(() => {}, 1000);
  }
});
`, { mode: 0o755 });
  return {
    scriptPath,
    readLaunches() {
      try {
        return fs.readFileSync(launchFile, 'utf8').split('\n').filter(Boolean);
      } catch {
        return [];
      }
    }
  };
}

function createJobWithFiles(workDir, name, fileNames) {
  const job = createJob({
    type: 'url_list',
    name,
    targetDir: path.join(workDir, 'downloads')
  });
  for (const fileName of fileNames) {
    addFile({
      jobId: job.id,
      url: `https://example.com/${fileName}`,
      relativePath: fileName,
      outputDir: path.join(workDir, 'downloads'),
      outputName: fileName
    });
  }
  return job;
}

async function waitFor(condition, timeoutMs = 10000) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function createQueue(scriptPath, policy = defaultDownloadPolicy) {
  return new DownloadQueue({
    aria2Binary: scriptPath,
    getToken: () => '',
    lowestSpeedLimit: '50K',
    timeout: 5,
    retryWait: 1,
    getPolicy: () => policy,
    maxRetries: 0
  });
}

test('active job keeps priority over older queued jobs after completing a file', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-priority-'));
  const fake = writeFakeAria2(workDir, 'exit');
  let queue;
  try {
    const low = createJobWithFiles(workDir, 'older-low-id', ['low.bin']);
    const high = createJobWithFiles(workDir, 'active-high-id', ['high-1.bin', 'high-2.bin']);
    queue = createQueue(fake.scriptPath);
    queue.startJob(high.id);

    await waitFor(() => getJob(low.id).status === 'completed' && getJob(high.id).status === 'completed');
    assert.deepEqual(fake.readLaunches(), ['high-1.bin', 'high-2.bin', 'low.bin']);
  } finally {
    await queue?.shutdown(500).catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('active job keeps priority over older queued jobs after a speed limit restart', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-priority-'));
  const fake = writeFakeAria2(workDir, 'stay');
  let queue;
  try {
    const low = createJobWithFiles(workDir, 'older-low-id', ['low.bin']);
    const high = createJobWithFiles(workDir, 'active-high-id', ['high.bin']);
    queue = createQueue(fake.scriptPath);
    queue.startJob(high.id);

    await waitFor(() => fake.readLaunches().length === 1);
    assert.equal(queue.restartActiveForSpeedLimit(), true);
    await waitFor(() => fake.readLaunches().length >= 2 && getJob(high.id).status === 'running');

    assert.deepEqual(fake.readLaunches(), ['high.bin', 'high.bin']);
    assert.equal(getJob(low.id).status, 'queued');
  } finally {
    await queue?.shutdown(500).catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('active job keeps priority over older queued jobs after an auto restart', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-priority-'));
  const fake = writeFakeAria2(workDir, 'progress');
  let queue;
  try {
    const policy = {
      ...defaultDownloadPolicy,
      autoRestartEnabled: true,
      behavior: { applyRules: 'any' },
      rules: {
        ...defaultDownloadPolicy.rules,
        lowSpeed: { enabled: true, speedLimit: '5K', durationSeconds: 1 },
        averageDrop: { ...defaultDownloadPolicy.rules.averageDrop, enabled: false }
      },
      restartLimits: {
        maxRestartsPerFile: 5,
        maxRestartsPerJob: 30,
        cooldownSeconds: 0
      }
    };
    const low = createJobWithFiles(workDir, 'older-low-id', ['low.bin']);
    const high = createJobWithFiles(workDir, 'active-high-id', ['high.bin']);
    queue = createQueue(fake.scriptPath, policy);
    queue.startJob(high.id);

    await waitFor(() => fake.readLaunches().length >= 2 && getJob(high.id).status === 'running');

    assert.deepEqual(fake.readLaunches(), ['high.bin', 'high.bin']);
    assert.equal(getJob(low.id).status, 'queued');
  } finally {
    await queue?.shutdown(500).catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
