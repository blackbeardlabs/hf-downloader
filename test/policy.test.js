const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-policy-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');
const { defaultDownloadPolicy } = require('../settings');
const { DownloadPolicyMonitor } = require('../policy');

after(() => {
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function makePolicy(configure) {
  const policy = JSON.parse(JSON.stringify(defaultDownloadPolicy));
  policy.autoRestartEnabled = true;
  policy.restartLimits.cooldownSeconds = 0;
  configure(policy);
  return policy;
}

test('evaluates the low-speed rule after enough samples', () => {
  const monitor = new DownloadPolicyMonitor();
  monitor.start(1, 10);
  const now = Date.now();
  monitor.state.samples = [
    { at: now - 4500, speedBps: 1024 },
    { at: now - 1000, speedBps: 1024 }
  ];
  const policy = makePolicy((p) => {
    p.rules.lowSpeed = { enabled: true, speedLimit: '5K', durationSeconds: 5 };
    p.rules.averageDrop.enabled = false;
  });

  const result = monitor.evaluate(policy);
  assert.ok(result);
  assert.match(result.reason, /low speed below 5K/);
});

test('evaluates the average-drop rule across long and recent windows', () => {
  const monitor = new DownloadPolicyMonitor();
  monitor.start(1, 10);
  const now = Date.now();
  monitor.state.samples = [
    { at: now - 400000, speedBps: 100 * 1024 },
    { at: now - 80000, speedBps: 10 * 1024 },
    { at: now - 1000, speedBps: 10 * 1024 }
  ];
  const policy = makePolicy((p) => {
    p.rules.lowSpeed.enabled = false;
    p.rules.averageDrop = {
      enabled: true,
      windowSeconds: 600,
      dropPercent: 50,
      durationSeconds: 90,
      minBaselineSpeed: '20K'
    };
  });

  const result = monitor.evaluate(policy);
  assert.ok(result);
  assert.match(result.reason, /speed dropped 50%/);
});

test('applyRules any and all combine enabled rules', () => {
  const monitor = new DownloadPolicyMonitor();
  monitor.start(1, 10);
  const now = Date.now();
  monitor.state.samples = [
    { at: now - 4500, speedBps: 1024 },
    { at: now - 1000, speedBps: 1024 }
  ];
  const policy = makePolicy((p) => {
    p.rules.lowSpeed = { enabled: true, speedLimit: '5K', durationSeconds: 5 };
    p.rules.averageDrop = {
      enabled: true,
      windowSeconds: 600,
      dropPercent: 50,
      durationSeconds: 90,
      minBaselineSpeed: '20K'
    };
  });

  const allPolicy = { ...policy, behavior: { applyRules: 'all' } };
  assert.equal(monitor.evaluate(allPolicy), null);
  const anyPolicy = { ...policy, behavior: { applyRules: 'any' } };
  assert.match(monitor.evaluate(anyPolicy).reason, /low speed below 5K/);
});

test('restart limits and cooldown suppress repeated auto restarts', () => {
  const monitor = new DownloadPolicyMonitor();
  monitor.start(1, 10);
  const now = Date.now();
  monitor.state.samples = [
    { at: now - 4500, speedBps: 1024 },
    { at: now - 1000, speedBps: 1024 }
  ];
  const policy = makePolicy((p) => {
    p.rules.lowSpeed = { enabled: true, speedLimit: '5K', durationSeconds: 5 };
    p.rules.averageDrop.enabled = false;
    p.restartLimits.cooldownSeconds = 60;
    p.restartLimits.maxRestartsPerFile = 1;
  });
  assert.ok(monitor.evaluate(policy));

  monitor.markRestart();
  assert.equal(monitor.state.samples.length, 0);
  monitor.state.samples = [
    { at: now - 4500, speedBps: 1024 },
    { at: now - 1000, speedBps: 1024 }
  ];
  assert.equal(monitor.evaluate(policy), null);

  const unlimited = makePolicy((p) => {
    p.rules.lowSpeed = { enabled: true, speedLimit: '5K', durationSeconds: 5 };
    p.rules.averageDrop.enabled = false;
    p.restartLimits.cooldownSeconds = 0;
    p.restartLimits.maxRestartsPerFile = 1;
  });
  assert.equal(monitor.evaluate(unlimited), null);
});

test('disabled auto restart and stopped monitors do not evaluate', () => {
  const monitor = new DownloadPolicyMonitor();
  const disabled = JSON.parse(JSON.stringify(defaultDownloadPolicy));
  monitor.start(1, 10);
  const now = Date.now();
  monitor.state.samples = [
    { at: now - 4500, speedBps: 0 },
    { at: now - 1000, speedBps: 0 }
  ];
  assert.equal(monitor.evaluate(disabled), null);
  monitor.stop();
  assert.equal(monitor.state, null);
});
