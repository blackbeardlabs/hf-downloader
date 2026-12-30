require('dotenv').config();

const fs = require('fs');
const express = require('express');
const path = require('path');
const {
  db,
  resetInterruptedWork,
  repairLegacyCompletedFileSizes,
  listHosts,
  getHost,
  getLocalHost,
  createHost,
  updateHost,
  deleteHost,
  createJob,
  addFile,
  listJobs,
  getJobWithStats,
  getJob,
  listFiles,
  countFiles,
  listModels,
  countModels,
  getModel
} = require('./db');
const { testHost } = require('./ssh');
const { DownloadQueue } = require('./queue');
const { fetchRepoFiles, assertValidRepoId } = require('./hf');
const { safeRelativePath, assertSafeTargetDir, splitOutput, filenameFromUrl } = require('./paths');
const { checkAria2, installAria2 } = require('./system');
const {
  getDownloadPolicy,
  saveDownloadPolicy,
  defaultDownloadPolicy,
  getHFToken,
  getHFTokenStatus,
  saveHFToken,
  clearHFToken,
  getModelRoots,
  saveModelRoots,
  getPrimaryModelRoot
} = require('./settings');
const { scanModelRoots, getScanStatus } = require('./modelIndexer');
const { badRequest, serviceUnavailable, sendError } = require('./errors');

const PORT = Number(process.env.PORT || 3021);

function ensureAria2() {
  const status = checkAria2();
  if (!status.installed) {
    throw serviceUnavailable('aria2c was not found. Install aria2 and make sure aria2c is available in PATH.');
  }
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function parsePatterns(value) {
  if (Array.isArray(value)) return value.map(String).map((v) => v.trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map((v) => v.trim()).filter(Boolean);
  return [];
}

function clampPercent(value) {
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function etaSeconds(remainingBytes, speedBps) {
  const remaining = Number(remainingBytes || 0);
  const speed = Number(speedBps || 0);
  if (remaining <= 0) return 0;
  if (speed <= 0) return null;
  return Math.ceil(remaining / speed);
}

function effectiveFileNumbers(file) {
  return {
    size: Number(file?.size || 0),
    downloaded: Number(file?.downloaded || 0)
  };
}

function effectiveJobStats(job) {
  return {
    totalFiles: Number(job.total_files || 0),
    completedFiles: Number(job.completed_files || 0),
    downloadedBytes: Number(job.downloaded_bytes || 0),
    totalBytes: Number(job.total_bytes || 0),
    unknownSizeFiles: Number(job.unknown_size_files || 0)
  };
}

function publicJob(job, speedBps = 0) {
  const {
    totalFiles,
    completedFiles,
    downloadedBytes,
    totalBytes,
    unknownSizeFiles
  } = effectiveJobStats(job);
  const byteProgress = totalBytes > 0 ? clampPercent((downloadedBytes / totalBytes) * 100) : null;
  const fileProgress = totalFiles > 0 ? clampPercent((completedFiles / totalFiles) * 100) : 0;
  const remainingBytes = totalBytes > 0 ? Math.max(totalBytes - downloadedBytes, 0) : null;
  const eta = unknownSizeFiles > 0 || remainingBytes === null ? null : etaSeconds(remainingBytes, speedBps);

  return {
    id: job.id,
    type: job.type,
    name: job.name,
    status: job.status,
    target_dir: job.target_dir,
    host_id: job.host_id,
    host_name: job.host_name,
    host_kind: job.host_kind,
    created_at: job.created_at,
    updated_at: job.updated_at,
    error: job.error,
    total_files: totalFiles,
    completed_files: completedFiles,
    downloaded_bytes: downloadedBytes,
    total_bytes: totalBytes,
    remaining_bytes: remainingBytes,
    unknown_size_files: unknownSizeFiles,
    progress_percent: byteProgress ?? fileProgress,
    progress_basis: byteProgress === null ? 'files' : 'bytes',
    eta_seconds: eta,
    speed_bps: speedBps
  };
}

function findReadme(dir, depth = 0, maxDepth = 4) {
  if (depth > maxDepth) return null;
  const candidate = path.join(dir, 'README.md');
  if (fs.existsSync(candidate)) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {}
  }
  if (depth >= maxDepth) return null;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findReadme(path.join(dir, entry.name), depth + 1, maxDepth);
    if (found) return found;
  }
  return null;
}

function readmeSearchForModel(model) {
  const containerDir = model.format === 'diffusers'
    ? model.path
    : path.dirname(model.path);
  const rootDir = model.root_dir;
  if (!rootDir) return { dir: containerDir, maxDepth: 4 };

  const relative = path.relative(rootDir, containerDir);
  const parts = relative.split(path.sep).filter(Boolean);
  if (!parts.length) {
    return { dir: containerDir, maxDepth: 0 };
  }
  if (parts.length >= 2) {
    return { dir: path.join(rootDir, parts[0], parts[1]), maxDepth: 4 };
  }
  return { dir: path.join(rootDir, parts[0]), maxDepth: 4 };
}

function hfTargetDirFromRoot(repoId) {
  assertValidRepoId(repoId);
  const root = assertSafeTargetDir(getPrimaryModelRoot());
  const repoPath = safeRelativePath(repoId);
  const repoParts = repoPath.split('/');
  const targetDir = path.resolve(root, ...repoParts);
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (targetDir !== root && !targetDir.startsWith(rootWithSep)) {
    throw badRequest('HF target path escapes Models root');
  }
  return targetDir;
}

function hfTargetDirFromBody(body) {
  const root = getPrimaryModelRoot();
  if (root) return hfTargetDirFromRoot(body.repoId);
  if (body.targetDir) return assertSafeTargetDir(body.targetDir);
  throw badRequest('Set Models root in Settings before importing Hugging Face repos');
}

function publicFile(file, queue) {
  const speedBps = queue.speedForFile(file.id);
  const { size, downloaded } = effectiveFileNumbers(file);
  const remaining = size > 0 ? Math.max(size - downloaded, 0) : null;
  const progress = size > 0
    ? clampPercent((downloaded / size) * 100)
    : (file.status === 'completed' ? 100 : null);

  return {
    ...file,
    downloaded,
    size: size || file.size,
    remaining_bytes: remaining,
    progress_percent: progress,
    eta_seconds: remaining === null ? null : etaSeconds(remaining, speedBps),
    speed_bps: speedBps,
    phase: queue.phaseForFile(file.id)
  };
}

function remainingJobBytes(jobId) {
  return listFiles(jobId).reduce((total, file) => {
    if (['completed', 'skipped'].includes(file.status)) return total;
    const size = Number(file.size || 0);
    const downloaded = Number(file.downloaded || 0);
    return total + (size > 0 ? Math.max(size - downloaded, 0) : 0);
  }, 0);
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1']);

function parseHostHeader(value) {
  if (typeof value !== 'string' || !value || value !== value.trim()) return null;
  const match = /^(localhost|127\.0\.0\.1)(?::(\d{1,5}))?$/i.exec(value);
  if (!match) return null;
  let port = null;
  if (match[2] !== undefined) {
    port = Number(match[2]);
    if (port < 1 || port > 65535) return null;
  }
  return { hostname: match[1].toLowerCase(), port };
}

function isAllowedRequestOrigin(origin, requestHost) {
  if (typeof origin !== 'string' || !origin) return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) return false;
  const hostname = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTNAMES.has(hostname) || hostname !== requestHost.hostname) return false;
  const originPort = parsed.port || '80';
  const requestPort = requestHost.port === null ? '80' : String(requestHost.port);
  return originPort === requestPort;
}

function localRequestGuard(req, res, next) {
  const requestHost = parseHostHeader(req.headers.host);
  if (!requestHost) {
    return res.status(403).json({ error: 'Forbidden: invalid Host header' });
  }
  if (req.headers.origin !== undefined && !isAllowedRequestOrigin(req.headers.origin, requestHost)) {
    return res.status(403).json({ error: 'Forbidden: cross-origin request rejected' });
  }
  return next();
}

function saveDownloadPolicyForQueue(queue, input) {
  const previousPolicy = getDownloadPolicy();
  const policy = saveDownloadPolicy(input || {});
  const restartedActiveDownload = previousPolicy.maxDownloadSpeed !== policy.maxDownloadSpeed
    ? queue.restartActiveForSpeedLimit()
    : false;
  if (previousPolicy.filesPerHost !== policy.filesPerHost && typeof queue.pump === 'function') {
    queue.pump();
  }
  return { policy, restartedActiveDownload };
}

function sshFields(input = {}) {
  const { kind = 'ssh', ssh_host, ssh_port = 22, ssh_user = '', ssh_key = '' } = input;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (kind !== 'ssh') throw badRequest('Only SSH hosts can be configured');
  if (!name || name.length > 64) throw badRequest('Host name must be 1 to 64 characters');
  if (typeof ssh_host !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/.test(ssh_host)) {
    throw badRequest('A valid SSH host is required');
  }
  if (typeof ssh_user !== 'string' || !/^[A-Za-z0-9._@-]{0,64}$/.test(ssh_user)) {
    throw badRequest('Invalid SSH user');
  }
  if (!Number.isInteger(ssh_port) || ssh_port < 1 || ssh_port > 65535) {
    throw badRequest('SSH port must be an integer from 1 to 65535');
  }
  if (typeof ssh_key !== 'string' || /[\r\n\0]/.test(ssh_key)) {
    throw badRequest('SSH key file path must be a single line without NUL characters');
  }
  return { name, ssh_host, ssh_port, ssh_user, ssh_key };
}

function downloadHost(id) {
  if (id == null) return getLocalHost();
  const host = Number.isSafeInteger(id) && getHost(id);
  if (!host) throw badRequest('host_id must reference an existing host');
  return host;
}

function resolveDownloadDirectory(body, host, localDirectory) {
  if (host.kind === 'ssh') {
    if (typeof body.targetDir !== 'string' || !body.targetDir.trim() || /[\r\n\0]/.test(body.targetDir)) {
      throw badRequest('A remote targetDir is required');
    }
    return body.targetDir.trim();
  }
  return localDirectory();
}

function createApp(queue, options = {}) {
  const app = express();
  app.use(localRequestGuard);
  app.use(express.json({ limit: '1mb' }));
  app.use('/vendor/fontawesome', express.static(path.join(__dirname, 'node_modules', '@fortawesome', 'fontawesome-free')));
  app.use('/vendor/marked', express.static(path.join(__dirname, 'node_modules', 'marked', 'lib')));
  app.use('/vendor/dompurify', express.static(path.join(__dirname, 'node_modules', 'dompurify', 'dist')));
  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, aria2c: checkAria2(), hfToken: getHFTokenStatus() });
  });

  app.get('/api/system/aria2', (req, res) => {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    res.json(checkAria2({ refresh }));
  });

  app.post('/api/system/aria2/install', asyncHandler(async (req, res) => {
    const result = await installAria2();
    res.json({ ...result, aria2c: checkAria2() });
  }));

  app.post('/api/system/pick-directory', asyncHandler(async (req, res) => {
    if (typeof options.pickDirectory !== 'function') {
      return res.status(501).json({ error: 'Native folder picker is not available' });
    }
    const body = req.body || {};
    const result = await options.pickDirectory({
      defaultPath: typeof body.defaultPath === 'string' ? body.defaultPath : undefined,
      title: typeof body.title === 'string' ? body.title : undefined
    });
    res.json(result || { canceled: true });
  }));

  app.get('/api/settings/hf-token', (req, res) => {
    res.json(getHFTokenStatus());
  });

  app.put('/api/settings/hf-token', (req, res) => {
    res.json(saveHFToken(req.body?.token));
  });

  app.delete('/api/settings/hf-token', (req, res) => {
    res.json(clearHFToken());
  });

  app.get('/api/settings/download-policy', (req, res) => {
    res.json({ policy: getDownloadPolicy(), defaults: defaultDownloadPolicy });
  });

  app.put('/api/settings/download-policy', (req, res) => {
    res.json(saveDownloadPolicyForQueue(queue, req.body));
  });

  app.get('/api/settings/model-roots', (req, res) => {
    res.json({ roots: getModelRoots() });
  });

  app.put('/api/settings/model-roots', (req, res) => {
    res.json({ roots: saveModelRoots(req.body?.roots || []) });
  });

  app.get('/api/models', (req, res) => {
    const filters = {
      search: req.query.search ? String(req.query.search) : '',
      domain: req.query.domain ? String(req.query.domain) : '',
      format: req.query.format ? String(req.query.format) : '',
      onlyIgnored: req.query.onlyIgnored === 'true'
    };
    const models = listModels(filters);
    const total = countModels();
    res.json({
      models,
      total
    });
  });

  app.get('/api/models/scan/status', (req, res) => {
    res.json(getScanStatus());
  });

  app.post('/api/models/scan', asyncHandler(async (req, res) => {
    const roots = Array.isArray(req.body?.roots) ? saveModelRoots(req.body.roots) : getModelRoots();
    res.json(await scanModelRoots(roots));
  }));

  app.post('/api/models/export-file', asyncHandler(async (req, res) => {
    if (typeof options.saveTextFile !== 'function') {
      return res.status(501).json({ error: 'Native save dialog is not available' });
    }
    const text = String(req.body?.text || '');
    if (!text.trim()) throw badRequest('Export text is empty');
    const suggestedName = String(req.body?.suggestedName || 'hf-downloader-models.txt');
    res.json(await options.saveTextFile({ text, suggestedName }));
  }));

  app.get('/api/models/:id', (req, res) => {
    const model = getModel(req.params.id);
    if (!model) return res.status(404).json({ error: 'model not found' });
    res.json({ model });
  });

  app.post('/api/models/:id/open-folder', asyncHandler(async (req, res) => {
    const model = getModel(req.params.id);
    if (!model) return res.status(404).json({ error: 'model not found' });
    if (typeof options.openFolder !== 'function') {
      return res.status(501).json({ error: 'Native folder opening is not available' });
    }
    const folder = model.format === 'diffusers' ? model.path : path.dirname(model.path);
    await options.openFolder(folder);
    res.json({ ok: true });
  }));

  app.put('/api/models/:id/toggle-ignored', (req, res) => {
    const model = getModel(req.params.id);
    if (!model) return res.status(404).json({ error: 'model not found' });
    const ignored = model.ignored ? 0 : 1;
    const { db } = require('./db');
    db.prepare('UPDATE model_index SET ignored = ? WHERE id = ?').run(ignored, model.id);
    res.json({ ignored: Boolean(ignored) });
  });

  app.get('/api/models/:id/readme', (req, res) => {
    const model = getModel(req.params.id);
    if (!model) return res.status(404).json({ error: 'model not found' });

    const { dir: searchDir, maxDepth } = readmeSearchForModel(model);
    const readmePath = findReadme(searchDir, 0, maxDepth);
    if (!readmePath) return res.status(404).json({ error: 'No README.md found for this model' });
    try {
      const content = fs.readFileSync(readmePath, 'utf8');
      res.json({ content });
    } catch {
      res.status(404).json({ error: 'No README.md found for this model' });
    }
  });

  app.get('/api/hosts', (req, res) => {
    res.json({ hosts: listHosts() });
  });

  app.post('/api/hosts', (req, res) => {
    res.status(201).json({ host: createHost(sshFields(req.body)) });
  });

  app.param('hostId', (req, res, next, id) => {
    const host = getHost(id);
    if (!host) return res.status(404).json({ error: 'Host not found' });
    if (host.kind === 'local') return res.status(400).json({ error: 'The local host is managed automatically' });
    req.downloadHost = host;
    next();
  });

  app.put('/api/hosts/:hostId', (req, res) => {
    const host = req.downloadHost;
    res.json({ host: updateHost(host.id, sshFields({ ...host, ...req.body })) });
  });

  app.delete('/api/hosts/:hostId', (req, res) => {
    const { id } = req.downloadHost;
    if (db.prepare('SELECT 1 FROM jobs WHERE host_id = ? LIMIT 1').get(id)) {
      return res.status(409).json({ error: 'Delete jobs referencing this host first' });
    }
    deleteHost(id);
    res.json({ ok: true });
  });

  app.post('/api/hosts/:hostId/test', asyncHandler(async (req, res) => {
    res.json(await testHost(req.downloadHost));
  }));

  app.get('/api/jobs', (req, res) => {
    res.json({ jobs: listJobs().map((job) => publicJob(job, queue.speedForJob(job.id))) });
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = getJobWithStats(req.params.id);
    if (!job) return res.status(404).json({ error: 'job not found' });
    res.json({ job: publicJob(job, queue.speedForJob(job.id)) });
  });

  app.get('/api/jobs/:id/files', (req, res) => {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'job not found' });
    res.json({ files: listFiles(req.params.id).map((file) => publicFile(file, queue)) });
  });

  app.get('/api/jobs/:id/disk-space', asyncHandler(async (req, res) => {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'job not found' });
    const requiredBytes = remainingJobBytes(job.id);
    if (job.host_kind === 'ssh') {
      return res.json({
        supported: false,
        sufficient: true,
        required_bytes: requiredBytes,
        available_bytes: null
      });
    }
    let availableBytes = null;
    if (typeof fs.promises.statfs === 'function') {
      try {
        const stats = await fs.promises.statfs(job.target_dir);
        availableBytes = Number(stats.bavail) * Number(stats.bsize);
      } catch {}
    }
    res.json({
      supported: availableBytes !== null,
      sufficient: availableBytes === null || requiredBytes <= availableBytes,
      required_bytes: requiredBytes,
      available_bytes: availableBytes
    });
  }));

  app.post('/api/jobs/:id/open-folder', asyncHandler(async (req, res) => {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'job not found' });
    if (job.host_kind === 'ssh') {
      return res.status(400).json({ error: 'Remote job folders can only be opened on the remote host' });
    }
    if (typeof options.openFolder !== 'function') {
      return res.status(501).json({ error: 'Native folder opening is not available' });
    }
    await options.openFolder(job.target_dir);
    res.json({ ok: true });
  }));

  app.post('/api/jobs', asyncHandler(async (req, res) => {
  const body = req.body || {};
  if (body.type !== 'url_list') {
    return res.status(400).json({ error: 'type must be url_list' });
  }
  const urls = Array.isArray(body.urls) ? body.urls.map(String).map((u) => u.trim()).filter(Boolean) : [];
  if (!urls.length) {
    return res.status(400).json({ error: 'urls must contain at least one URL' });
  }

  const host = downloadHost(body.host_id);
  const targetDir = resolveDownloadDirectory(body, host, () => assertSafeTargetDir(body.targetDir));
  const outputs = urls.map((url, index) => {
    const relativePath = filenameFromUrl(url, index);
    return { url, output: splitOutput(targetDir, relativePath, host.kind === 'ssh') };
  });
  if (host.kind !== 'ssh') {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const job = createJob({
    host_id: host.id,
    type: 'url_list',
    name: String(body.name || 'manual-downloads').trim() || 'manual-downloads',
    targetDir
  });

  outputs.forEach(({ url, output }) => {
    addFile({
      jobId: job.id,
      url,
      relativePath: output.relativePath,
      outputDir: output.outputDir,
      outputName: output.outputName
    });
  });

  res.status(201).json({ job: publicJob(getJobWithStats(job.id), 0) });
  }));

  app.post('/api/hf/files', asyncHandler(async (req, res) => {
  const body = req.body || {};
  const files = await fetchRepoFiles({
    repoId: body.repoId,
    repoType: body.repoType || 'model',
    revision: body.revision || 'main',
    include: parsePatterns(body.include),
    exclude: parsePatterns(body.exclude),
    token: getHFToken()
  });

  res.json({
    files: files.map((file) => ({
      relativePath: file.relativePath,
      size: file.size
    }))
  });
  }));

  app.post('/api/hf/import', asyncHandler(async (req, res) => {
  const body = req.body || {};
  assertValidRepoId(body.repoId);
  const repoType = body.repoType || 'model';
  const revision = body.revision || 'main';
  const host = downloadHost(body.host_id);
  const targetDir = resolveDownloadDirectory(body, host, () => hfTargetDirFromBody(body));
  if (host.kind !== 'ssh') {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  const selectedPaths = Array.isArray(body.selectedFiles)
    ? new Set(body.selectedFiles.map((item) => safeRelativePath(item)))
    : null;

  let files = await fetchRepoFiles({
    repoId: body.repoId,
    repoType,
    revision,
    include: parsePatterns(body.include),
    exclude: parsePatterns(body.exclude),
    token: getHFToken()
  });

  if (selectedPaths) {
    files = files.filter((file) => selectedPaths.has(file.relativePath));
  }

  if (!files.length) {
    return res.status(400).json({ error: 'No files matched the selected files or include/exclude rules' });
  }

  const job = createJob({
    host_id: host.id,
    type: 'hf_repo',
    name: `${body.repoId}@${revision}`,
    targetDir
  });

  files.forEach((file) => {
    const output = splitOutput(targetDir, file.relativePath, host.kind === 'ssh');
    addFile({
      jobId: job.id,
      url: file.url,
      relativePath: output.relativePath,
      outputDir: output.outputDir,
      outputName: output.outputName,
      size: file.size,
      sha256: file.oid || null
    });
  });

  res.status(201).json({ job: publicJob(getJobWithStats(job.id), 0), files_added: countFiles(job.id) });
  }));

  app.put('/api/jobs/:id/start', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  if (job.host_kind === 'local') ensureAria2();
  queue.startJob(job.id);
  res.json({ job: publicJob(getJobWithStats(job.id), queue.speedForJob(job.id)) });
  });

  app.put('/api/jobs/:id/resume', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  if (job.host_kind === 'local') ensureAria2();
  queue.startJob(job.id);
  res.json({ job: publicJob(getJobWithStats(job.id), queue.speedForJob(job.id)) });
  });

  app.put('/api/jobs/:id/pause', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  queue.pauseJob(job.id);
  res.json({ job: publicJob(getJobWithStats(job.id), 0) });
  });

  app.put('/api/jobs/:id/cancel', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  queue.cancelJob(job.id);
  res.json({ job: publicJob(getJobWithStats(job.id), 0) });
  });

  app.delete('/api/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  queue.deleteJob(job.id);
  res.json({ ok: true });
  });

  app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' && err.message.includes('hosts.name')) {
    return res.status(400).json({ error: 'A host with that name already exists' });
  }
  sendError(res, err);
  });

  return app;
}

function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function startServer(options = {}) {
  resetInterruptedWork();
  repairLegacyCompletedFileSizes();
  checkAria2();

  const queue = new DownloadQueue({
    getToken: getHFToken,
    lowestSpeedLimit: process.env.LOWEST_SPEED_LIMIT || '50K',
    timeout: Number(process.env.ARIA2_TIMEOUT || 60),
    retryWait: Number(process.env.ARIA2_RETRY_WAIT || 10),
    retryBackoffMs: envNumber('ARIA2_RETRY_BACKOFF_MS', 5000),
    retryMaxBackoffMs: envNumber('ARIA2_RETRY_MAX_BACKOFF_MS', 60000),
    getPolicy: getDownloadPolicy
  });

  const app = createApp(queue, options);
  const port = Number(options.port ?? PORT);
  const server = app.listen(port, '127.0.0.1', () => {
    if (options.log !== false) {
      console.log(`hf-downloader listening at http://localhost:${port}`);
    }
  });

  return { app, server, queue, port };
}

function closeHttpServer(server) {
  return new Promise((resolve) => {
    if (!server || !server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  });
}

function shutdownServer(handle) {
  if (!handle) return Promise.resolve();
  if (handle.shutdownPromise) return handle.shutdownPromise;

  handle.shutdownPromise = (async () => {
    try {
      if (handle.queue && typeof handle.queue.shutdown === 'function') {
        await handle.queue.shutdown();
      }
    } finally {
      await closeHttpServer(handle.server);
      if (db.open) db.close();
    }
  })();
  return handle.shutdownPromise;
}

if (require.main === module) {
  try {
    const handle = startServer();
    let shutdownStarted = false;
    const shutdown = (signal) => {
      if (shutdownStarted) return;
      shutdownStarted = true;
      console.log(`Received ${signal}, shutting down`);
      shutdownServer(handle)
        .then(() => process.exit(0))
        .catch((error) => {
          console.error(error.message);
          process.exit(1);
        });
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error(error.message);
    console.error('Linux Mint / Ubuntu / Debian: sudo apt update && sudo apt install aria2');
    console.error('macOS: brew install aria2');
    console.error('Windows: winget install aria2.aria2');
    process.exit(1);
  }
}

module.exports = {
  createApp,
  startServer,
  shutdownServer,
  ensureAria2,
  saveDownloadPolicyForQueue
};
