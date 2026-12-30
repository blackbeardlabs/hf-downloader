const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-settings-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;

const { db } = require('../db');
const {
  defaultDownloadPolicy,
  validateDownloadPolicy,
  saveDownloadPolicy,
  getDownloadPolicy
} = require('../settings');

after(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('connections per file defaults to 4 and accepts 1 through 16', () => {
  assert.equal(validateDownloadPolicy(defaultDownloadPolicy).connectionsPerFile, 4);
  assert.equal(validateDownloadPolicy({ ...defaultDownloadPolicy, connectionsPerFile: undefined }).connectionsPerFile, 4);
  for (const value of [1, 4, 16]) {
    assert.equal(
      validateDownloadPolicy({ ...defaultDownloadPolicy, connectionsPerFile: value }).connectionsPerFile,
      value
    );
  }
});

test('connections per file rejects out-of-range and non-integer values', () => {
  for (const value of [0, 17, 2.5, -1, 'fast']) {
    assert.throws(
      () => validateDownloadPolicy({ ...defaultDownloadPolicy, connectionsPerFile: value }),
      /connectionsPerFile/,
      String(value)
    );
  }
});

test('connections per file persists in the download policy', () => {
  const saved = saveDownloadPolicy({ ...defaultDownloadPolicy, connectionsPerFile: 8 });
  assert.equal(saved.connectionsPerFile, 8);
  assert.equal(getDownloadPolicy().connectionsPerFile, 8);
});

test('files per host defaults to 1 and accepts 1 through 3', () => {
  assert.equal(validateDownloadPolicy(defaultDownloadPolicy).filesPerHost, 1);
  for (const value of [1, 2, 3]) {
    assert.equal(
      validateDownloadPolicy({ ...defaultDownloadPolicy, filesPerHost: value }).filesPerHost,
      value
    );
  }
});

test('files per host rejects out-of-range and non-integer values', () => {
  for (const value of [0, 4, 1.5, 'fast']) {
    assert.throws(
      () => validateDownloadPolicy({ ...defaultDownloadPolicy, filesPerHost: value }),
      /filesPerHost/,
      String(value)
    );
  }
});

test('download speed is unlimited by default', () => {
  const policy = validateDownloadPolicy(defaultDownloadPolicy);
  assert.equal(policy.maxDownloadSpeed, '0');
});

test('download speed accepts aria2 K, M, and G values', () => {
  for (const value of ['500K', '12.5M', '1G']) {
    const policy = validateDownloadPolicy({
      ...defaultDownloadPolicy,
      maxDownloadSpeed: value
    });
    assert.equal(policy.maxDownloadSpeed, value);
  }
});

test('download speed rejects invalid values', () => {
  assert.throws(
    () => validateDownloadPolicy({ ...defaultDownloadPolicy, maxDownloadSpeed: 'fast' }),
    /Invalid speed value/
  );
});

test('download speed cannot trigger the enabled low-speed restart rule continuously', () => {
  assert.throws(
    () => validateDownloadPolicy({
      ...defaultDownloadPolicy,
      maxDownloadSpeed: '5K',
      autoRestartEnabled: true
    }),
    /must be higher than the low-speed restart threshold/
  );
});
