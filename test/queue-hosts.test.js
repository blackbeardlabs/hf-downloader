const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick, setTimeout: sleep } = require('timers/promises');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-queue-hosts-'));
process.env.HF_DOWNLOADER_DATA_DIR = dir;
const { db, createHost, createJob, addFile, getJob, listFiles } = require('../db');
const { DownloadQueue } = require('../queue');
const { defaultDownloadPolicy } = require('../settings');
const remote = createHost({ name: 'Lab', ssh_host: 'box' });

afterEach(() => db.exec('DELETE FROM jobs'));
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function job(hostId) {
  const { id } = createJob({ type: 'url_list', name: 'test', targetDir: dir, host_id: hostId });
  addFile({ jobId: id, url: 'https://example.com/a', relativePath: 'a', outputDir: dir, outputName: 'a' });
  return id;
}

function setup(t, overrides = {}) {
  const runs = [];
  function run(host, file, options) {
    let finish;
    const promise = new Promise((resolve) => { finish = resolve; });
    const child = {
      exitCode: null, signalCode: null,
      kill(signal) {
        this.signalCode = signal;
        finish({ ok: false });
        return true;
      }
    };
    runs.push({ host, file, child, finish, progress: options.onProgress });
    return { child, promise };
  }
  const queue = new DownloadQueue({
    getPolicy: () => defaultDownloadPolicy,
    runAria2: (file, options) => run(null, file, options),
    runRemoteAria2: run,
    ...overrides
  });
  t.after(() => queue.shutdown());
  return { queue, runs };
}

test('simultaneous jobs report independent progress, pause and switch only their host', async (t) => {
  const { queue, runs } = setup(t);
  const a = job(null);
  const b = job(remote.id);
  const c = job(remote.id);
  queue.pump();
  assert.equal(runs.length, 2);
  const local = runs.find((r) => !r.host);
  const ssh = runs.find((r) => r.host);
  assert.equal(ssh.host.id, remote.id);
  local.progress({ speedBps: 10, downloaded: 5 });
  ssh.progress({ speedBps: 20, downloaded: 8 });
  assert.equal(queue.speedForJob(a), 10);
  assert.equal(queue.speedForJob(b), 20);
  assert.equal(queue.speedForFile(ssh.file.id), 20);
  assert.equal(listFiles(a)[0].downloaded, 5);
  queue.pauseJob(a);
  await tick();
  assert.equal(queue.speedForJob(a), 0);
  assert.equal(getJob(b).status, 'running');
  assert.equal(ssh.child.signalCode, null);
  queue.startJob(c);
  assert.equal(runs.length, 2);
  await tick();
  await tick();
  assert.equal(ssh.child.signalCode, 'SIGTERM');
  assert.equal(getJob(b).status, 'paused');
  assert.equal(runs[2].file.job_id, c);
  assert.equal(getJob(a).status, 'paused');
});

test('speed change restarts all hosts and shutdown waits for both', async (t) => {
  const { queue, runs } = setup(t);
  const a = job();
  const b = job(remote.id);
  queue.startJob(a);
  queue.startJob(b);
  assert.equal(queue.restartActiveForSpeedLimit(), true);
  await tick();
  await tick();
  assert.equal(runs.length, 4);
  await queue.shutdown();
  assert.ok(runs.every((run) => run.child.signalCode === 'SIGTERM'));
  assert.equal(getJob(a).status, 'paused');
  assert.equal(getJob(b).status, 'paused');
});

test('reports aria2 sub-status phases while a file is active', async (t) => {
  const { queue, runs } = setup(t);
  const a = job();
  queue.startJob(a);
  assert.equal(runs.length, 1);
  const fileId = runs[0].file.id;

  assert.equal(queue.phaseForFile(fileId), 'connecting');
  assert.equal(queue.phaseForJob(a), 'connecting');
  runs[0].progress({ phase: 'allocating', speedBps: 0 });
  assert.equal(queue.phaseForFile(fileId), 'allocating');
  runs[0].progress({ phase: 'downloading', speedBps: 10 });
  assert.equal(queue.phaseForJob(a), 'downloading');
  runs[0].progress({ phase: 'retrying' });
  assert.equal(queue.phaseForFile(fileId), 'retrying');

  runs[0].finish({ ok: false, error: 'network' });
  await tick();
  assert.equal(queue.phaseForFile(fileId), null);
});

test('retry backoff remains independent across hosts', async (t) => {
  const { queue, runs } = setup(t, { retryBackoffMs: 20 });
  const a = job();
  const b = job(remote.id);
  queue.pump();
  for (const run of runs) run.finish({ ok: false, error: 'network' });
  await tick();
  queue.pump();
  assert.equal(runs.length, 2);
  queue.pauseJob(a);
  await sleep(50);
  assert.equal(runs.length, 3);
  assert.equal(runs[2].file.job_id, b);
  runs[2].finish({ ok: false, error: 'network' });
  await tick();
  assert.notEqual(getJob(b).status, 'failed');
  assert.equal(getJob(b).error, null);
  await sleep(80);
  assert.equal(runs.length, 4);
  assert.equal(runs[3].file.job_id, b);
  assert.equal(getJob(a).status, 'paused');
  assert.equal(listFiles(a)[0].attempts, 1);
});
