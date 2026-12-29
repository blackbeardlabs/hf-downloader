const fs = require('fs');
const path = require('path');
const {
  getJob,
  updateJob,
  updateFile,
  nextQueuedFile,
  markQueuedFiles,
  hasIncompleteFiles,
  listFiles,
  deleteJob
} = require('./db');
const { runAria2 } = require('./aria2');
const { DownloadPolicyMonitor } = require('./policy');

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
    this.active = null;
    this.preferredJobId = null;
    this.shuttingDown = false;
    this.shutdownPromise = null;
    this.maxRetries = Math.floor(nonNegativeNumber(options.maxRetries, 5));
    this.retryBackoffMs = nonNegativeNumber(options.retryBackoffMs, 5000);
    this.retryMaxBackoffMs = Math.max(
      nonNegativeNumber(options.retryMaxBackoffMs, 60000),
      this.retryBackoffMs
    );
    this.retryTimer = null;
    this.monitor = new DownloadPolicyMonitor();
    this.progress = {
      jobId: null,
      fileId: null,
      speedBps: 0,
      percent: null,
      updatedAt: 0
    };
  }

  startJob(jobId) {
    const job = getJob(jobId);
    const nextJobId = Number(jobId);
    if (!job) throw new Error('job not found');
    if (job.status === 'cancelled') throw new Error('cancelled jobs cannot be started');
    if (this.shuttingDown) throw new Error('Server is shutting down');
    if (this.active && this.active.jobId === nextJobId) {
      if (this.active.reason === 'paused' || this.active.reason === 'resume') {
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
      this.active.reason = 'job_switch';
      updateFile(this.active.fileId, { status: 'paused' });
      updateJob(this.active.jobId, { status: 'paused', error: null });
      this.active.child?.kill('SIGTERM');
    }

    markQueuedFiles(jobId);
    updateJob(nextJobId, { status: 'queued', error: null });
    this.pump();
  }

  pauseJob(jobId) {
    const job = getJob(jobId);
    if (!job) throw new Error('job not found');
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
    if (!job) throw new Error('job not found');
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
    if (!job) throw new Error('job not found');
    if (this.active && this.active.jobId === Number(jobId)) {
      this.active.reason = 'deleted';
      this.active.child?.kill('SIGTERM');
    }
    if (this.preferredJobId === Number(jobId)) this.preferredJobId = null;
    deleteJob(jobId);
  }

  speedForJob(jobId) {
    if (this.progress.jobId !== Number(jobId)) return 0;
    if (Date.now() - this.progress.updatedAt > 5000) return 0;
    return this.progress.speedBps || 0;
  }

  speedForFile(fileId) {
    if (this.progress.fileId !== Number(fileId)) return 0;
    if (Date.now() - this.progress.updatedAt > 5000) return 0;
    return this.progress.speedBps || 0;
  }

  restartActiveForSpeedLimit() {
    if (!this.active?.child) return false;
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

    active.reason = 'shutdown';
    this.monitor.stop();
    this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };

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
    if (this.active) return;

    const job = this.findNextRunnableJob();
    if (!job) return;

    const file = nextQueuedFile(job.id);
    if (!file) {
      const done = !hasIncompleteFiles(job.id);
      updateJob(job.id, { status: done ? 'completed' : 'failed', error: done ? null : 'No queued files remain' });
      setImmediate(() => this.pump());
      return;
    }

    this.runFile(job, file);
  }

  findNextRunnableJob() {
    const { db } = require('./db');
    if (this.preferredJobId) {
      const preferred = db.prepare(`
        SELECT * FROM jobs
        WHERE id = ? AND status IN ('queued', 'running')
      `).get(this.preferredJobId);
      if (preferred) {
        this.preferredJobId = null;
        return preferred;
      }
      this.preferredJobId = null;
    }

    return db.prepare(`
      SELECT * FROM jobs
      WHERE status IN ('queued', 'running')
      ORDER BY id ASC
      LIMIT 1
    `).get();
  }

  runFile(job, file) {
    updateJob(job.id, { status: 'running', error: null });
    updateFile(file.id, {
      status: 'downloading',
      attempts: file.attempts + 1,
      last_error: null
    });

    this.monitor.start(job.id, file.id);

    const policy = this.options.getPolicy();
    let knownSize = file.size;
    const { child, promise } = runAria2(file, {
      ...this.options,
      maxDownloadSpeed: policy.maxDownloadSpeed,
      onProgress: (progress) => {
        this.progress = {
          jobId: job.id,
          fileId: file.id,
          speedBps: Number.isFinite(progress.speedBps) ? progress.speedBps : this.progress.speedBps || 0,
          percent: progress.percent ?? this.progress.percent,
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
    });
    const activeState = {
      jobId: job.id,
      fileId: file.id,
      child,
      reason: null,
      killTimer: null,
      done: null
    };
    this.active = activeState;

    activeState.done = promise.then((result) => {
      const active = this.active;
      this.active = null;
      if (active?.killTimer) clearTimeout(active.killTimer);
      const latestFile = listFiles(job.id).find((item) => item.id === file.id) || file;

      if (active && active.reason === 'shutdown') {
        this.monitor.stop();
        this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
        updateFile(file.id, { status: 'paused', last_error: null });
        updateJob(job.id, { status: 'paused', error: 'Server shut down while job was running' });
        return;
      }

      if (active && active.reason === 'paused') {
        this.monitor.stop();
        this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
        updateFile(file.id, { status: 'paused' });
        updateJob(job.id, { status: 'paused', error: null });
        return;
      }

      if (active && active.reason === 'resume') {
        this.monitor.stop();
        this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
        markQueuedFiles(job.id);
        updateJob(job.id, { status: 'queued', error: null });
        setImmediate(() => this.pump());
        return;
      }

      if (active && active.reason === 'job_switch') {
        this.monitor.stop();
        this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
        updateFile(file.id, { status: 'paused' });
        updateJob(job.id, { status: 'paused', error: null });
        setImmediate(() => this.pump());
        return;
      }

      if (active && active.reason === 'cancelled') {
        this.monitor.stop();
        this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
        updateJob(job.id, { status: 'cancelled', error: null });
        return;
      }

      if (active && active.reason === 'deleted') {
        this.monitor.stop();
        this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
        return;
      }

      if (active && active.reason === 'auto_restart') {
        this.preferredJobId = job.id;
        this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
        updateFile(file.id, { status: 'queued', last_error: active.restartMessage || 'Auto restart' });
        setImmediate(() => this.pump());
        return;
      }

      if (active && active.reason === 'speed_limit_changed') {
        this.monitor.stop();
        this.preferredJobId = job.id;
        this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
        updateFile(file.id, { status: 'queued', last_error: null });
        setImmediate(() => this.pump());
        return;
      }

      if (result.ok) {
        this.monitor.stop();
        const diskSize = finalFileSize(latestFile);
        const size = diskSize || latestFile.size || latestFile.downloaded || file.size || file.downloaded || null;
        updateFile(file.id, { status: 'completed', size, downloaded: size, last_error: null });
        this.preferredJobId = job.id;
      } else if (result.nonRetryable || result.childError) {
        this.monitor.stop();
        updateFile(file.id, { status: 'failed', last_error: result.error || 'Download failed' });
        updateJob(job.id, { status: 'failed', error: result.error || 'Download failed' });
      } else {
        const failedAttempt = Number(file.attempts || 0) + 1;
        const baseError = result.error || 'Download failed';
        if (failedAttempt > this.maxRetries) {
          const error = `${baseError}\n\nDownload failed after ${failedAttempt} attempt${failedAttempt === 1 ? '' : 's'} (retry limit: ${this.maxRetries}).`;
          this.monitor.stop();
          updateFile(file.id, { status: 'failed', last_error: error });
          updateJob(job.id, { status: 'failed', error });
        } else {
          this.monitor.stop();
          updateFile(file.id, { status: 'queued', last_error: baseError });
          this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
          this.preferredJobId = job.id;
          this.scheduleRetry(retryDelayForAttempt(failedAttempt, this));
          return;
        }
      }

      this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
      setImmediate(() => this.pump());
    }).catch((error) => {
      const active = this.active;
      this.active = null;
      if (active?.killTimer) clearTimeout(active.killTimer);
      this.progress = { jobId: null, fileId: null, speedBps: 0, percent: null, updatedAt: 0 };
      updateFile(file.id, { status: 'queued', last_error: error.message });
      this.preferredJobId = job.id;
      setImmediate(() => this.pump());
    });
  }

}

module.exports = {
  DownloadQueue,
  resolveReportedFileSize,
  retryDelayForAttempt
};
