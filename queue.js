const fs = require('fs');
const path = require('path');
const {
  db,
  getHost,
  getLocalHost,
  getJob,
  updateJob,
  updateFile,
  nextQueuedFile,
  markQueuedFiles,
  hasIncompleteFiles,
  listFiles,
  deleteJob
} = require('./db');
const { runRemoteAria2 } = require('./ssh');
const { runAria2 } = require('./aria2');
const { DownloadPolicyMonitor } = require('./policy');
const { badRequest, notFound, serviceUnavailable } = require('./errors');

function finalFileSize(file) {
  try {
    const stat = fs.statSync(path.join(file.output_dir, file.output_name));
    return stat.isFile() ? stat.size : null;
  } catch {
    return null;
  }
}

function resolveReportedFileSize(existingSize, reportedSize) {
  if (!Number.isFinite(reportedSize) || reportedSize <= 0) return null;
  if (!existingSize || existingSize <= 0) return reportedSize;
  if (existingSize <= 1024 && reportedSize > existingSize) return reportedSize;
  return null;
}

function nonNegativeNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function retryDelayForAttempt(attempt, options = {}) {
  const baseMs = nonNegativeNumber(options.retryBackoffMs, 5000);
  const maxMs = Math.max(nonNegativeNumber(options.retryMaxBackoffMs, 60000), baseMs);
  const exponent = Math.max(0, Number(attempt) - 1);
  return Math.min(baseMs * (2 ** exponent), maxMs);
}

class DownloadQueue {
  constructor(options) {
    this.options = options;
    this.hosts = new Map();
    this.localId = getLocalHost().id;
    this.shuttingDown = false;
  }

  // Preserve the local queue's inspection API.
  get active() {
    return this.hosts.get(this.localId)?.active || null;
  }

  get retryTimer() {
    return this.hosts.get(this.localId)?.retryTimer || null;
  }

  forHost(id) {
    if (!this.hosts.has(id)) this.hosts.set(id, new HostQueue(id, this.options));
    return this.hosts.get(id);
  }

  forJob(id) {
    const job = getJob(id);
    if (!job) throw notFound('job not found');
    return this.forHost(job.host_id ?? this.localId);
  }

  startJob(id) {
    if (this.shuttingDown) throw serviceUnavailable('Server is shutting down');
    this.forJob(id).startJob(id);
  }

  pauseJob(id) {
    this.forJob(id).pauseJob(id);
  }

  cancelJob(id) {
    this.forJob(id).cancelJob(id);
  }

  deleteJob(id) {
    this.forJob(id).deleteJob(id);
  }

  pump() {
    if (this.shuttingDown) return;
    const hosts = db.prepare(`
      SELECT DISTINCT COALESCE(host_id, ?) AS id FROM jobs WHERE status IN ('queued', 'running')
    `).all(this.localId);
    for (const host of hosts) this.forHost(host.id).pump();
  }

  speedForJob(id) {
    for (const queue of this.hosts.values()) {
      if (queue.progress?.jobId === Number(id)) return queue.speed();
    }
    return 0;
  }

  speedForFile(id) {
    for (const queue of this.hosts.values()) {
      if (queue.progress?.fileId === Number(id)) return queue.speed();
    }
    return 0;
  }

  phaseForJob(id) {
    for (const queue of this.hosts.values()) {
      if (queue.progress?.jobId === Number(id)) return queue.phase();
    }
    return null;
  }

  phaseForFile(id) {
    for (const queue of this.hosts.values()) {
      if (queue.progress?.fileId === Number(id)) return queue.phase();
    }
    return null;
  }

  restartActiveForSpeedLimit() {
    let restarted = false;
    for (const queue of this.hosts.values()) {
      if (queue.restartActiveForSpeedLimit()) restarted = true;
    }
    return restarted;
  }

  shutdown(graceMs) {
    this.shuttingDown = true;
    this.shutdownPromise ??= Promise.all([...this.hosts.values()].map((queue) => queue.shutdown(graceMs)));
    return this.shutdownPromise;
  }
}

// Each host owns its transfer, policy history, priority and backoff.
class HostQueue {
  constructor(hostId, options) {
    this.hostId = hostId;
    this.options = options;
    this.active = null;
    this.preferredJobId = null;
    this.shuttingDown = false;
    this.shutdownPromise = null;
    this.retryBackoffMs = nonNegativeNumber(options.retryBackoffMs, 5000);
    this.retryMaxBackoffMs = Math.max(
      nonNegativeNumber(options.retryMaxBackoffMs, 60000),
      this.retryBackoffMs
    );
    this.retryTimer = null;
    this.monitor = new DownloadPolicyMonitor();
    this.progress = null;
  }

  clearRetry(jobId) {
    if (!this.retryTimer || this.preferredJobId !== Number(jobId)) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.preferredJobId = null;
  }

  startJob(jobId) {
    const job = getJob(jobId);
    const nextJobId = Number(jobId);
    if (!job) throw notFound('job not found');
    if (job.status === 'cancelled') throw badRequest('cancelled jobs cannot be started');
    if (this.shuttingDown) throw serviceUnavailable('Server is shutting down');
    if (this.retryTimer) {
      if (this.preferredJobId !== nextJobId) updateJob(this.preferredJobId, { status: 'paused' });
      this.clearRetry(this.preferredJobId);
    }
    if (this.active && this.active.jobId === nextJobId) {
      if (['paused', 'resume', 'job_switch'].includes(this.active.reason)) {
        this.preferredJobId = nextJobId;
        this.active.reason = 'resume';
        updateJob(nextJobId, { status: 'queued', error: null });
        return;
      }
      updateJob(nextJobId, { status: 'running', error: null });
      return;
    }

    this.preferredJobId = nextJobId;
    if (this.active && this.active.jobId !== nextJobId) {
      if (!['deleted', 'cancelled'].includes(this.active.reason)) {
        this.active.reason = 'job_switch';
        updateFile(this.active.fileId, { status: 'paused' });
        updateJob(this.active.jobId, { status: 'paused', error: null });
        this.active.child?.kill('SIGTERM');
      }
    }

    markQueuedFiles(jobId);
    updateJob(nextJobId, { status: 'queued', error: null });
    this.pump();
  }

  pauseJob(jobId) {
    const job = getJob(jobId);
    if (!job) throw notFound('job not found');
    this.clearRetry(jobId);
    if (this.active && this.active.jobId === Number(jobId)) {
      this.active.reason = 'paused';
      this.active.child?.kill('SIGTERM');
    }
    updateJob(jobId, { status: 'paused', error: null });
    for (const file of listFiles(jobId)) {
      if (file.status === 'downloading') {
        updateFile(file.id, { status: 'paused' });
      }
    }
  }

  cancelJob(jobId) {
    const job = getJob(jobId);
    if (!job) throw notFound('job not found');
    this.clearRetry(jobId);
    if (this.active && this.active.jobId === Number(jobId)) {
      this.active.reason = 'cancelled';
      updateFile(this.active.fileId, { status: 'paused' });
      this.active.child?.kill('SIGTERM');
    }
    if (this.preferredJobId === Number(jobId)) this.preferredJobId = null;
    updateJob(jobId, { status: 'cancelled', error: null });
  }

  deleteJob(jobId) {
    const job = getJob(jobId);
    if (!job) throw notFound('job not found');
    this.clearRetry(jobId);
    if (this.active && this.active.jobId === Number(jobId)) {
      this.active.reason = 'deleted';
      this.active.child?.kill('SIGTERM');
    }
    if (this.preferredJobId === Number(jobId)) this.preferredJobId = null;
    deleteJob(jobId);
  }

  speed() {
    if (this.active?.reason || Date.now() - this.progress.updatedAt > 5000) return 0;
    return this.progress.speedBps || 0;
  }

  phase() {
    if (!this.progress || this.active?.reason) return null;
    return this.progress.phase || null;
  }

  restartActiveForSpeedLimit() {
    if (!this.active?.child || this.active.reason) return false;
    const previousReason = this.active.reason;
    this.active.reason = 'speed_limit_changed';
    if (this.active.child.kill('SIGTERM')) return true;
    this.active.reason = previousReason;
    return false;
  }

  scheduleRetry(delayMs) {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.pump();
    }, delayMs);
  }

  shutdown(graceMs = 5000) {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shuttingDown = true;
    this.preferredJobId = null;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    const active = this.active;
    if (!active) {
      this.shutdownPromise = Promise.resolve();
      return this.shutdownPromise;
    }

    if (!['deleted', 'cancelled'].includes(active.reason)) active.reason = 'shutdown';
    this.monitor.stop();
    this.progress = null;

    const child = active.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {}
      active.killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {}
        }
      }, graceMs);
    }

    this.shutdownPromise = active.done || Promise.resolve();
    return this.shutdownPromise;
  }

  pump() {
    if (this.shuttingDown) return;
    if (this.active || this.retryTimer) return;

    const job = this.findNextRunnableJob();
    if (!job) return;

    const file = nextQueuedFile(job.id);
    if (!file) {
      const done = !hasIncompleteFiles(job.id);
      updateJob(job.id, {
        status: done ? 'completed' : 'paused',
        error: done ? null : 'No runnable files remain'
      });
      setImmediate(() => this.pump());
      return;
    }

    this.runFile(job, file);
  }

  findNextRunnableJob() {
    const job = db.prepare(`
      SELECT * FROM jobs
      WHERE (host_id = ? OR (host_id IS NULL AND ? = 'local'))
        AND status IN ('queued', 'running')
      ORDER BY id = ? DESC, id ASC LIMIT 1
    `).get(this.hostId, getHost(this.hostId)?.kind ?? null, this.preferredJobId);
    this.preferredJobId = null;
    return job;
  }

  runFile(job, file) {
    const host = getHost(this.hostId);
    updateJob(job.id, { status: 'running', error: null });
    updateFile(file.id, {
      status: 'downloading',
      attempts: file.attempts + 1,
      last_error: null
    });

    this.monitor.start(job.id, file.id);
    this.progress = {
      jobId: job.id,
      fileId: file.id,
      speedBps: 0,
      percent: null,
      phase: 'connecting',
      updatedAt: Date.now()
    };

    const policy = this.options.getPolicy();
    let knownSize = file.size;
    const options = {
      ...this.options,
      maxDownloadSpeed: policy.maxDownloadSpeed,
      connectionsPerFile: policy.connectionsPerFile,
      onProgress: (progress) => {
        if (this.active?.reason || this.active?.fileId !== file.id) return;
        this.progress = {
          jobId: job.id,
          fileId: file.id,
          speedBps: Number.isFinite(progress.speedBps) ? progress.speedBps : this.progress?.speedBps || 0,
          percent: progress.percent ?? this.progress?.percent,
          phase: progress.phase ?? this.progress?.phase ?? 'connecting',
          updatedAt: Date.now()
        };
        const updates = {};
        if (Number.isFinite(progress.downloaded)) updates.downloaded = progress.downloaded;
        const nextSize = resolveReportedFileSize(knownSize, progress.size);
        if (nextSize !== null) {
          knownSize = nextSize;
          updates.size = nextSize;
        }
        if (Object.keys(updates).length) updateFile(file.id, updates);
        this.monitor.record(progress.speedBps || 0, this.options.getPolicy());
        const decision = this.monitor.evaluate(this.options.getPolicy());
        if (decision && this.active && this.active.fileId === file.id) {
          this.monitor.markRestart();
          this.active.reason = 'auto_restart';
          this.active.restartMessage = `Auto restart: ${decision.reason}`;
          this.active.child?.kill('SIGTERM');
        }
      }
    };
    const activeState = {
      jobId: job.id, fileId: file.id, reason: null
    };
    this.active = activeState;
    let transfer;
    try {
      transfer = host.kind === 'ssh'
        ? (options.runRemoteAria2 || runRemoteAria2)(host, file, options)
        : (options.runAria2 || runAria2)(file, options);
    } catch (error) {
      transfer = { promise: Promise.reject(error) };
    }
    activeState.child = transfer.child;
    activeState.done = transfer.promise.catch((error) => ({
      ok: false, nonRetryable: true, error: error.message
    })).then((result) => {
      const active = this.active;
      this.active = null;
      this.monitor.stop();
      this.progress = null;
      if (active.killTimer) clearTimeout(active.killTimer);
      if (active.reason === 'deleted' || active.reason === 'cancelled') {
        if (this.preferredJobId) setImmediate(() => this.pump());
        return;
      }

      if (active.reason === 'shutdown') {
        updateFile(file.id, { status: 'paused', last_error: null });
        updateJob(job.id, { status: 'paused', error: 'Server shut down while job was running' });
        return;
      }

      if (active.reason === 'paused') {
        updateFile(file.id, { status: 'paused' });
        updateJob(job.id, { status: 'paused', error: null });
        return;
      }

      if (active.reason === 'resume') {
        markQueuedFiles(job.id);
        updateJob(job.id, { status: 'queued', error: null });
        setImmediate(() => this.pump());
        return;
      }

      if (active.reason === 'job_switch') {
        updateFile(file.id, { status: 'paused' });
        updateJob(job.id, { status: 'paused', error: null });
        setImmediate(() => this.pump());
        return;
      }

      if (active.reason === 'auto_restart') {
        this.preferredJobId = job.id;
        updateFile(file.id, { status: 'queued', last_error: active.restartMessage || 'Auto restart' });
        setImmediate(() => this.pump());
        return;
      }

      if (active.reason === 'speed_limit_changed') {
        this.preferredJobId = job.id;
        updateFile(file.id, { status: 'queued', last_error: null });
        setImmediate(() => this.pump());
        return;
      }

      if (result.ok) {
        const latestFile = listFiles(job.id).find((item) => item.id === file.id) || file;
        const diskSize = host.kind === 'local' ? finalFileSize(latestFile) : null;
        const size = diskSize || latestFile.size || latestFile.downloaded || file.size || file.downloaded || null;
        updateFile(file.id, { status: 'completed', size, downloaded: size, last_error: null });
        this.preferredJobId = job.id;
      } else {
        const failedAttempt = Number(file.attempts || 0) + 1;
        updateFile(file.id, { status: 'queued', last_error: result.error || 'Download failed' });
        this.preferredJobId = job.id;
        this.scheduleRetry(retryDelayForAttempt(failedAttempt, this));
        return;
      }

      setImmediate(() => this.pump());
    });
  }

}

module.exports = {
  DownloadQueue,
  resolveReportedFileSize,
  retryDelayForAttempt
};
