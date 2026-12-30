const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('timers/promises');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-queue-concurrency-'));
process.env.HF_DOWNLOADER_DATA_DIR = dir;
const { db, createJob, addFile, getJob, listFiles } = require('../db');
const { DownloadQueue } = require('../queue');
const { defaultDownloadPolicy } = require('../settings');

afterEach(() => db.exec('DELETE FROM jobs'));
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function createJobWithFiles(count) {
  const { id } = createJob({ type: 'url_list', name: 'concurrency', targetDir: dir });
  for (let index = 0; index < count; index += 1) {
    addFile({
      jobId: id,
      url: `https://example.com/file-${index}`,
      relativePath: `file-${index}`,
      outputDir: dir,
      outputName: `file-${index}`
    });
  }
  return id;
}

function setupQueue(t, filesPerHost) {
  const policy = { ...defaultDownloadPolicy, filesPerHost };
  const runs = [];
  const queue = new DownloadQueue({
    getPolicy: () => policy,
    runAria2: (file, options) => {
      let finish;
      const promise = new Promise((resolve) => { finish = resolve; });
      const child = {
        exitCode: null,
        signalCode: null,
        kill(signal) {
          this.signalCode = signal;
          finish({ ok: false });
          return true;
        }
      };
      runs.push({ file, child, finish, progress: options.onProgress });
      return { child, promise };
    }
  });
  t.after(() => queue.shutdown());
  return { queue, runs };
}

test('default policy runs one file at a time per host', async (t) => {
  const { queue, runs } = setupQueue(t, 1);
  const jobId = createJobWithFiles(2);
  queue.pump();
  assert.equal(runs.length, 1);
  assert.equal(getJob(jobId).status, 'running');
  queue.pauseJob(jobId);
  await tick();
});

test('filesPerHost runs multiple files concurrently and reports combined speed', async (t) => {
  const { queue, runs } = setupQueue(t, 2);
  const jobId = createJobWithFiles(3);
  queue.startJob(jobId);
  assert.equal(runs.length, 2);
  assert.notEqual(runs[0].file.id, runs[1].file.id);
  assert.equal(listFiles(jobId).filter((file) => file.status === 'downloading').length, 2);

  runs[0].progress({ speedBps: 10, downloaded: 5 });
  runs[1].progress({ speedBps: 20, downloaded: 8 });
  assert.equal(queue.speedForJob(jobId), 30);
  assert.equal(queue.speedForFile(runs[0].file.id), 10);

  runs[0].finish({ ok: true });
  await tick();
  await tick();
  assert.equal(runs.length, 3);
  assert.equal(getJob(jobId).status, 'running');

  runs[1].finish({ ok: true });
  runs[2].finish({ ok: true });
  await tick();
  await tick();
  assert.equal(getJob(jobId).status, 'completed');
});

test('pauseJob stops all concurrent files on a host', async (t) => {
  const { queue, runs } = setupQueue(t, 2);
  const jobId = createJobWithFiles(3);
  queue.pump();
  assert.equal(runs.length, 2);

  queue.pauseJob(jobId);
  assert.equal(runs.every((run) => run.child.signalCode === 'SIGTERM'), true);
  await tick();
  await tick();
  assert.equal(getJob(jobId).status, 'paused');
  assert.equal(runs.length, 2);
});
