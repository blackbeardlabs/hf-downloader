const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-job-stats-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db, createJob, addFile, updateFile, updateJob, listFiles } = require('../db');
const { startServer, shutdownServer } = require('../server');

const downloadDir = path.join(dataDir, 'downloads');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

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

test('legacy completed sizes are repaired at startup and job polling no longer stats files', async () => {
  fs.mkdirSync(downloadDir, { recursive: true });
  fs.writeFileSync(path.join(downloadDir, 'legacy.bin'), Buffer.alloc(4096));
  fs.writeFileSync(path.join(downloadDir, 'normal.bin'), Buffer.alloc(4096));

  const job = createJob({
    type: 'url_list',
    name: 'legacy-size-job',
    targetDir: downloadDir
  });
  const entries = [
    ['legacy.bin', 100, 100],
    ['normal.bin', 8192, 8192],
    ['missing.bin', 200, 200]
  ];
  for (const [name, size, downloaded] of entries) {
    const fileId = addFile({
      jobId: job.id,
      url: `https://example.com/${name}`,
      relativePath: name,
      outputDir: downloadDir,
      outputName: name,
      size
    });
    updateFile(fileId, { status: 'completed', downloaded });
  }
  updateJob(job.id, { status: 'completed', error: null });

  let handle;
  try {
    handle = startServer({ port: 0, log: false });
    if (!handle.server.listening) await once(handle.server, 'listening');
    const port = handle.server.address().port;

    const stored = Object.fromEntries(listFiles(job.id).map((file) => [file.output_name, file]));
    assert.equal(stored['legacy.bin'].size, 4096);
    assert.equal(stored['legacy.bin'].downloaded, 4096);
    assert.equal(stored['normal.bin'].size, 8192);
    assert.equal(stored['normal.bin'].downloaded, 8192);
    assert.equal(stored['missing.bin'].size, 200);
    assert.equal(stored['missing.bin'].downloaded, 200);

    fs.writeFileSync(path.join(downloadDir, 'legacy.bin'), Buffer.alloc(9000));
    fs.rmSync(path.join(downloadDir, 'normal.bin'), { force: true });

    const jobsResponse = await requestJson(port, '/api/jobs');
    assert.equal(jobsResponse.status, 200);
    assert.equal(jobsResponse.json.jobs.length, 1);
    const publicJob = jobsResponse.json.jobs[0];
    assert.equal(publicJob.total_files, 3);
    assert.equal(publicJob.completed_files, 3);
    assert.equal(publicJob.downloaded_bytes, 4096 + 8192 + 200);
    assert.equal(publicJob.total_bytes, 4096 + 8192 + 200);
    assert.equal(publicJob.remaining_bytes, 0);
    assert.equal(publicJob.progress_percent, 100);

    const filesResponse = await requestJson(port, `/api/jobs/${job.id}/files`);
    assert.equal(filesResponse.status, 200);
    const sizes = Object.fromEntries(
      filesResponse.json.files.map((file) => [file.output_name, { size: file.size, downloaded: file.downloaded }])
    );
    assert.deepEqual(sizes['legacy.bin'], { size: 4096, downloaded: 4096 });
    assert.deepEqual(sizes['normal.bin'], { size: 8192, downloaded: 8192 });
    assert.deepEqual(sizes['missing.bin'], { size: 200, downloaded: 200 });
  } finally {
    if (handle) await shutdownServer(handle);
  }
});
