const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-server-api-'));
const modelsRoot = path.join(dataDir, 'models');
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;
const originalHFToken = process.env.HF_TOKEN;
delete process.env.HF_TOKEN;

const { db } = require('../db');
const { startServer, shutdownServer } = require('../server');
delete process.env.HF_TOKEN;

const exportCalls = [];
let handle;
let port;

before(async () => {
  fs.mkdirSync(modelsRoot, { recursive: true });
  handle = startServer({
    port: 0,
    log: false,
    saveTextFile: async (args) => {
      exportCalls.push(args);
      return { ok: true, path: path.join(dataDir, 'exported.txt') };
    }
  });
  if (!handle.server.listening) await once(handle.server, 'listening');
  port = handle.server.address().port;
});

after(async () => {
  if (handle) await shutdownServer(handle);
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (originalHFToken === undefined) delete process.env.HF_TOKEN;
  else process.env.HF_TOKEN = originalHFToken;
});

function requestJson({ method = 'GET', requestPath, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: `127.0.0.1:${port}` };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: requestPath,
      headers
    }, (res) => {
      let responseBody = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { responseBody += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(responseBody) });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function waitFor(check, timeoutMs = 10000) {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('HF token endpoints save, report, and clear the stored token', async () => {
  const initial = await requestJson({ requestPath: '/api/settings/hf-token' });
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.json, { hasToken: false, source: 'none' });

  const saved = await requestJson({
    method: 'PUT',
    requestPath: '/api/settings/hf-token',
    body: { token: 'hf_route_test_token' }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.hasToken, true);
  assert.equal(saved.json.source, 'stored');
  assert.equal(JSON.stringify(saved.json).includes('hf_route_test_token'), false);

  const health = await requestJson({ requestPath: '/api/health' });
  assert.equal(health.status, 200);
  assert.equal(health.json.hfToken.hasToken, true);

  const cleared = await requestJson({ method: 'DELETE', requestPath: '/api/settings/hf-token' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.hasToken, false);
});

test('download policy and model root settings validate and persist', async () => {
  const current = await requestJson({ requestPath: '/api/settings/download-policy' });
  assert.equal(current.status, 200);
  assert.equal(current.json.policy.connectionsPerFile, 4);

  const saved = await requestJson({
    method: 'PUT',
    requestPath: '/api/settings/download-policy',
    body: { ...current.json.policy, connectionsPerFile: 8 }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.policy.connectionsPerFile, 8);

  const invalid = await requestJson({
    method: 'PUT',
    requestPath: '/api/settings/download-policy',
    body: { ...current.json.policy, connectionsPerFile: 17 }
  });
  assert.equal(invalid.status, 400);
  assert.match(invalid.json.error, /connectionsPerFile/);

  const roots = await requestJson({
    method: 'PUT',
    requestPath: '/api/settings/model-roots',
    body: { roots: [modelsRoot] }
  });
  assert.equal(roots.status, 200);
  assert.deepEqual(roots.json.roots, [modelsRoot]);

  const relative = await requestJson({
    method: 'PUT',
    requestPath: '/api/settings/model-roots',
    body: { roots: ['relative/models'] }
  });
  assert.equal(relative.status, 400);
  assert.match(relative.json.error, /absolute path/);

  const fetched = await requestJson({ requestPath: '/api/settings/model-roots' });
  assert.equal(fetched.status, 200);
  assert.deepEqual(fetched.json.roots, [modelsRoot]);
});

test('model scan, ignore toggle, and export endpoints work', async () => {
  const pipelineDir = path.join(modelsRoot, 'owner', 'pipeline');
  fs.mkdirSync(pipelineDir, { recursive: true });
  fs.writeFileSync(path.join(pipelineDir, 'model_index.json'), JSON.stringify({
    _class_name: 'StableDiffusionPipeline',
    unet: ['diffusers', 'UNet2DConditionModel'],
    scheduler: ['diffusers', 'DDIMScheduler'],
    vae: ['diffusers', 'AutoencoderKL']
  }));

  const scan = await requestJson({ method: 'POST', requestPath: '/api/models/scan' });
  assert.equal(scan.status, 200);
  assert.equal(scan.json.running, true);
  await waitFor(async () => {
    const status = await requestJson({ requestPath: '/api/models/scan/status' });
    return status.json.running === false;
  });

  const listed = await requestJson({ requestPath: '/api/models' });
  assert.equal(listed.status, 200);
  const model = listed.json.models.find((item) => item.path === pipelineDir);
  assert.ok(model);
  assert.equal(model.domain, 'image');

  const ignored = await requestJson({
    method: 'PUT',
    requestPath: `/api/models/${model.id}/toggle-ignored`
  });
  assert.equal(ignored.status, 200);
  assert.equal(ignored.json.ignored, true);

  const visible = await requestJson({ requestPath: '/api/models' });
  assert.equal(visible.json.models.some((item) => item.id === model.id), false);
  const onlyIgnored = await requestJson({ requestPath: '/api/models?onlyIgnored=true' });
  assert.equal(onlyIgnored.json.models.some((item) => item.id === model.id), true);

  const exported = await requestJson({
    method: 'POST',
    requestPath: '/api/models/export-file',
    body: { text: 'model list', suggestedName: 'my-models.txt' }
  });
  assert.equal(exported.status, 200);
  assert.deepEqual(exported.json, { ok: true, path: path.join(dataDir, 'exported.txt') });
  assert.deepEqual(exportCalls.at(-1), { text: 'model list', suggestedName: 'my-models.txt' });

  const empty = await requestJson({
    method: 'POST',
    requestPath: '/api/models/export-file',
    body: { text: '   ' }
  });
  assert.equal(empty.status, 400);
});

test('job endpoints create, pause, cancel, delete, and report missing jobs', async () => {
  const created = await requestJson({
    method: 'POST',
    requestPath: '/api/jobs',
    body: {
      type: 'url_list',
      name: 'api-job',
      targetDir: path.join(dataDir, 'downloads'),
      urls: ['https://example.com/file.bin']
    }
  });
  assert.equal(created.status, 201);
  const jobId = created.json.job.id;

  const files = await requestJson({ requestPath: `/api/jobs/${jobId}/files` });
  assert.equal(files.status, 200);
  assert.equal(files.json.files.length, 1);

  const diskSpace = await requestJson({ requestPath: `/api/jobs/${jobId}/disk-space` });
  assert.equal(diskSpace.status, 200);
  assert.equal(typeof diskSpace.json.supported, 'boolean');
  assert.equal(typeof diskSpace.json.sufficient, 'boolean');
  assert.equal(diskSpace.json.required_bytes, 0);
  assert.equal(
    diskSpace.json.supported,
    diskSpace.json.available_bytes !== null
  );

  const paused = await requestJson({
    method: 'PUT',
    requestPath: `/api/jobs/${jobId}/pause`
  });
  assert.equal(paused.status, 200);
  assert.equal(paused.json.job.status, 'paused');

  const cancelled = await requestJson({
    method: 'PUT',
    requestPath: `/api/jobs/${jobId}/cancel`
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.json.job.status, 'cancelled');

  const deleted = await requestJson({
    method: 'DELETE',
    requestPath: `/api/jobs/${jobId}`
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.json, { ok: true });
  assert.equal((await requestJson({ requestPath: `/api/jobs/${jobId}` })).status, 404);

  for (const action of ['start', 'pause', 'resume', 'cancel']) {
    const response = await requestJson({
      method: 'PUT',
      requestPath: `/api/jobs/999999/${action}`
    });
    assert.equal(response.status, 404, action);
  }
  assert.equal(
    (await requestJson({ method: 'DELETE', requestPath: '/api/jobs/999999' })).status,
    404
  );
});

test('hosts endpoint lists the protected local host', async () => {
  const res = await requestJson({ requestPath: '/api/hosts' });
  assert.equal(res.status, 200);
  assert.equal(res.json.hosts.some((host) => host.kind === 'local'), true);
});
