const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-hosts-'));
process.env.HF_DOWNLOADER_DATA_DIR = dir;
const legacy = new Database(path.join(dir, 'app.db'));
legacy.exec(`
  CREATE TABLE jobs (id INTEGER PRIMARY KEY, type TEXT, name TEXT, status TEXT,
    target_dir TEXT, created_at TEXT, updated_at TEXT, error TEXT);
  INSERT INTO jobs (id, name, status) VALUES (1, 'legacy', 'paused');
`);
legacy.close();

const store = require('../db');
const { createApp } = require('../server');

after(() => {
  store.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('migration preserves legacy jobs and defaults new jobs to the protected local host', () => {
  const local = store.getLocalHost();
  assert.deepEqual(store.listHosts(), [local]);
  assert.equal(store.getJob(1).host_id, null);
  assert.equal(store.listJobs()[0].host_name, local.name);
  const job = store.createJob({ type: 'url_list', name: 'new', targetDir: dir });
  assert.equal(job.host_id, local.id);
  assert.throws(() => store.deleteHost(local.id), /local host/);
  assert.throws(() => store.updateHost(local.id, { kind: 'ssh' }), /local host/);
  assert.throws(() => store.createHost({ name: 'another', kind: 'local' }), /UNIQUE/);
});

test('SSH host CRUD enforces case-insensitive uniqueness', () => {
  const host = store.createHost({ name: 'Lab', ssh_host: 'box' });
  assert.equal(host.ssh_port, 22);
  assert.throws(() => store.createHost({ name: 'LAB' }), /UNIQUE/);
  assert.equal(store.updateHost(host.id, { name: 'Office' }).ssh_host, 'box');
  assert.equal(store.getHost(host.id).name, 'Office');
  store.deleteHost(host.id);
  assert.equal(store.getHost(host.id), undefined);
});

test('host API validates settings and routes URL and HF jobs to POSIX paths', async (t) => {
  const server = createApp({ speedForJob: () => 0 }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const request = fetch;
  async function api(route, method = 'GET', body, status = 200) {
    const response = await request(`http://127.0.0.1:${server.address().port}/api/${route}`, {
      method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  const [local] = (await api('hosts')).hosts;
  await api(`hosts/${local.id}`, 'DELETE', undefined, 400);
  const fields = { name: 'Node', ssh_host: 'compute.example', ssh_user: 'user' };
  for (const invalid of [
    { kind: 'local' }, { name: ' ' }, { name: 'n'.repeat(65) }, { ssh_host: '-bad' },
    { ssh_user: 'user x' }, { ssh_port: 0 }, { ssh_port: 1.5 }, { ssh_port: 65536 },
    { ssh_key: 'bad\npath' }, { ssh_key: 'bad\0path' }
  ]) {
    await api('hosts', 'POST', { ...fields, ...invalid }, 400);
  }
  const { host } = await api('hosts', 'POST', fields, 201);
  const route = `hosts/${host.id}`;
  await api(route, 'PUT', { name: 'Renamed' });
  const targetDir = path.join(dir, 'remote').replaceAll('\\', '/');
  const body = { type: 'url_list', urls: ['https://example.com/a'], targetDir, host_id: host.id };
  await api('jobs', 'POST', { ...body, host_id: 9999 }, 400);
  await api('hf/import', 'POST', { ...body, host_id: 9999 }, 400);
  const { job } = await api('jobs', 'POST', body, 201);
  assert.equal(job.host_name, 'Renamed');
  assert.equal((await api('jobs')).jobs[0].host_id, host.id);
  await api(route, 'DELETE', undefined, 409);

  t.mock.method(global, 'fetch', async () => Response.json([{ type: 'file', path: 'sub/a.bin', size: 12 }]));
  const hf = await api('hf/import', 'POST', { ...body, repoId: 'owner/model' }, 201);
  assert.equal(hf.job.target_dir, targetDir);
  assert.equal(store.listFiles(hf.job.id)[0].output_dir, `${targetDir}/sub`);
  assert.equal(fs.existsSync(targetDir), false);
  store.deleteJob(job.id);
  store.deleteJob(hf.job.id);
  await api(route, 'DELETE');
});
