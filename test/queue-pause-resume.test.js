const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-queue-pause-resume-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, createJob, addFile, getJob, listFiles } = require('../db');
const { DownloadQueue } = require('../queue');
const { defaultDownloadPolicy } = require('../settings');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function writeFakeAria2(dir) {
  const countFile = path.join(dir, 'launches.txt');
  const termFile = path.join(dir, 'sigterm.txt');
  const scriptPath = path.join(dir, 'aria2c');
  fs.writeFileSync(scriptPath, `#!/usr/bin/env node
const fs = require('fs');
const countFile = ${JSON.stringify(countFile)};
const termFile = ${JSON.stringify(termFile)};
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let count = 0;
  try { count = Number(fs.readFileSync(countFile, 'utf8')) || 0; } catch {}
  count += 1;
  fs.writeFileSync(countFile, String(count));
  process.on('SIGTERM', () => {
    fs.writeFileSync(termFile, String(count));
    if (count === 1) {
      setTimeout(() => process.exit(0), 150);
    } else {
      process.exit(0);
    }
  });
  setInterval(() => {}, 1000);
});
`, { mode: 0o755 });
  return {
    scriptPath,
    readLaunches() {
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

test('pause followed immediately by resume restarts after aria2c finishes exiting', { skip: process.platform === 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-pause-resume-'));
  const fake = writeFakeAria2(workDir);
  let queue;
  try {
    const job = createJob({
      type: 'url_list',
      name: 'pause-resume-test',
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
      aria2Binary: fake.scriptPath,
      getToken: () => '',
      lowestSpeedLimit: '50K',
      timeout: 5,
      retryWait: 1,
      getPolicy: () => defaultDownloadPolicy
    });

    queue.startJob(job.id);
    await waitFor(() => fake.readLaunches() === 1);

    queue.pauseJob(job.id);
    queue.startJob(job.id);

    assert.equal(queue.active?.reason, 'resume');
    assert.equal(getJob(job.id).status, 'queued');

    await waitFor(() => fake.readLaunches() >= 2);
    await waitFor(() => getJob(job.id).status === 'running');
    const [file] = listFiles(job.id);
    assert.equal(file.status, 'downloading');
    assert.equal(queue.active?.reason, null);
  } finally {
    await queue?.shutdown(500).catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
