const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-token-'));
process.env.HF_DOWNLOADER_DATA_DIR = dataDir;
const originalHFToken = process.env.HF_TOKEN;
delete process.env.HF_TOKEN;

const { db, getSetting, setSetting } = require('../db');
const { getHFToken, getHFTokenStatus, saveHFToken, clearHFToken } = require('../settings');

after(() => {
  if (originalHFToken === undefined) {
    delete process.env.HF_TOKEN;
  } else {
    process.env.HF_TOKEN = originalHFToken;
  }
  if (db.open) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function createFakeSafeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (text) => Buffer.from(`encrypted:${text}`, 'utf8'),
    decryptString: (buffer) => {
      const text = Buffer.from(buffer).toString('utf8');
      if (!text.startsWith('encrypted:')) throw new Error('bad ciphertext');
      return text.slice('encrypted:'.length);
    }
  };
}

test('stores the HF token encrypted when Electron safeStorage is available', () => {
  const safeStorage = createFakeSafeStorage();
  saveHFToken('hf_secret_token_123', safeStorage);

  const stored = getSetting('hfToken');
  assert.equal(stored.encrypted, true);
  assert.equal(stored.token.includes('hf_secret_token_123'), false);
  assert.equal(Buffer.from(stored.token, 'base64').toString('utf8'), 'encrypted:hf_secret_token_123');
  assert.equal(getHFToken(safeStorage), 'hf_secret_token_123');
  assert.deepEqual(getHFTokenStatus(safeStorage), { hasToken: true, source: 'stored' });
  assert.equal(getHFToken(null), '');
});

test('migrates legacy plaintext tokens to encrypted storage when safeStorage is available', () => {
  const safeStorage = createFakeSafeStorage();
  setSetting('hfToken', { token: 'legacy_plaintext_token' });

  assert.equal(getHFToken(safeStorage), 'legacy_plaintext_token');
  const stored = getSetting('hfToken');
  assert.equal(stored.encrypted, true);
  assert.equal(stored.token.includes('legacy_plaintext_token'), false);
  assert.equal(getHFToken(safeStorage), 'legacy_plaintext_token');
});

test('falls back to plaintext storage when safeStorage is unavailable', () => {
  const safeStorage = createFakeSafeStorage({ available: false });
  saveHFToken('hf_plain_token', safeStorage);

  const stored = getSetting('hfToken');
  assert.equal(stored.encrypted, undefined);
  assert.equal(stored.token, 'hf_plain_token');
  assert.equal(getHFToken(safeStorage), 'hf_plain_token');
  assert.equal(getHFToken(null), 'hf_plain_token');
});

test('returns no token when encrypted data cannot be decrypted', () => {
  const safeStorage = createFakeSafeStorage();
  saveHFToken('hf_unreadable_token', safeStorage);
  const brokenSafeStorage = {
    ...safeStorage,
    decryptString: () => {
      throw new Error('keychain unavailable');
    }
  };

  assert.equal(getHFToken(brokenSafeStorage), '');
  assert.deepEqual(getHFTokenStatus(brokenSafeStorage), { hasToken: false, source: 'none' });
});

test('clearing the token removes the stored value', () => {
  saveHFToken('hf_to_clear', createFakeSafeStorage());
  clearHFToken();
  assert.equal(getSetting('hfToken'), null);
});
