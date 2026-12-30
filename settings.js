const path = require('path');
const { getSetting, setSetting, deleteSetting } = require('./db');
const { badRequest } = require('./errors');

const SETTINGS_KEY = 'downloadPolicy';
const HF_TOKEN_KEY = 'hfToken';
const MODEL_ROOTS_KEY = 'modelRoots';
const LEGACY_HF_DOWNLOAD_ROOT_KEY = 'hfDownloadRoot';

const defaultDownloadPolicy = {
  maxDownloadSpeed: '0',
  connectionsPerFile: 4,
  filesPerHost: 1,
  autoRestartEnabled: false,
  behavior: {
    applyRules: 'any'
  },
  rules: {
    lowSpeed: {
      enabled: true,
      speedLimit: '5K',
      durationSeconds: 120
    },
    averageDrop: {
      enabled: false,
      windowSeconds: 600,
      dropPercent: 50,
      durationSeconds: 90,
      minBaselineSpeed: '20K'
    }
  },
  restartLimits: {
    maxRestartsPerFile: 5,
    maxRestartsPerJob: 30,
    cooldownSeconds: 60
  }
};

function parseSpeed(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  const match = String(value || '').trim().match(/^(\d+(?:\.\d+)?)\s*([KMG]?)(?:B|iB)?$/i);
  if (!match) throw badRequest(`Invalid speed value: ${value}`);
  const n = Number(match[1]);
  const unit = match[2].toUpperCase();
  const multiplier = unit === 'G'
    ? 1024 * 1024 * 1024
    : unit === 'M'
      ? 1024 * 1024
      : unit === 'K'
        ? 1024
        : 1;
  const bytes = Math.round(n * multiplier);
  if (!Number.isSafeInteger(bytes)) throw badRequest(`Invalid speed value: ${value}`);
  return bytes;
}

function intInRange(value, name, min, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw badRequest(`${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

function bool(value) {
  return Boolean(value);
}

function validateDownloadPolicy(input) {
  const src = input || {};
  const policy = JSON.parse(JSON.stringify(defaultDownloadPolicy));

  const maxDownloadSpeed = String(src.maxDownloadSpeed ?? policy.maxDownloadSpeed).trim() || '0';
  const maxDownloadSpeedBytes = parseSpeed(maxDownloadSpeed);
  policy.maxDownloadSpeed = maxDownloadSpeedBytes === 0 ? '0' : maxDownloadSpeed;
  policy.connectionsPerFile = intInRange(src.connectionsPerFile ?? policy.connectionsPerFile, 'connectionsPerFile', 1, 16);
  policy.filesPerHost = intInRange(src.filesPerHost ?? policy.filesPerHost, 'filesPerHost', 1, 3);
  policy.autoRestartEnabled = bool(src.autoRestartEnabled);
  policy.behavior.applyRules = src.behavior?.applyRules === 'all' ? 'all' : 'any';

  policy.rules.lowSpeed.enabled = bool(src.rules?.lowSpeed?.enabled);
  policy.rules.lowSpeed.speedLimit = String(src.rules?.lowSpeed?.speedLimit || policy.rules.lowSpeed.speedLimit).trim();
  parseSpeed(policy.rules.lowSpeed.speedLimit);
  policy.rules.lowSpeed.durationSeconds = intInRange(src.rules?.lowSpeed?.durationSeconds ?? policy.rules.lowSpeed.durationSeconds, 'lowSpeed.durationSeconds', 5);

  policy.rules.averageDrop.enabled = bool(src.rules?.averageDrop?.enabled);
  policy.rules.averageDrop.windowSeconds = intInRange(src.rules?.averageDrop?.windowSeconds ?? policy.rules.averageDrop.windowSeconds, 'averageDrop.windowSeconds', 30);
  policy.rules.averageDrop.dropPercent = intInRange(src.rules?.averageDrop?.dropPercent ?? policy.rules.averageDrop.dropPercent, 'averageDrop.dropPercent', 1, 99);
  policy.rules.averageDrop.durationSeconds = intInRange(src.rules?.averageDrop?.durationSeconds ?? policy.rules.averageDrop.durationSeconds, 'averageDrop.durationSeconds', 5);
  policy.rules.averageDrop.minBaselineSpeed = String(src.rules?.averageDrop?.minBaselineSpeed || policy.rules.averageDrop.minBaselineSpeed).trim();
  parseSpeed(policy.rules.averageDrop.minBaselineSpeed);

  policy.restartLimits.maxRestartsPerFile = intInRange(src.restartLimits?.maxRestartsPerFile ?? policy.restartLimits.maxRestartsPerFile, 'maxRestartsPerFile', 0);
  policy.restartLimits.maxRestartsPerJob = intInRange(src.restartLimits?.maxRestartsPerJob ?? policy.restartLimits.maxRestartsPerJob, 'maxRestartsPerJob', 0);
  policy.restartLimits.cooldownSeconds = intInRange(src.restartLimits?.cooldownSeconds ?? policy.restartLimits.cooldownSeconds, 'cooldownSeconds', 0);

  if (
    policy.autoRestartEnabled &&
    policy.rules.lowSpeed.enabled &&
    maxDownloadSpeedBytes > 0 &&
    maxDownloadSpeedBytes <= parseSpeed(policy.rules.lowSpeed.speedLimit)
  ) {
    throw badRequest('Maximum download speed must be higher than the low-speed restart threshold, or the low-speed rule must be disabled');
  }

  return policy;
}

function getDownloadPolicy() {
  const stored = getSetting(SETTINGS_KEY);
  return validateDownloadPolicy(stored || defaultDownloadPolicy);
}

function saveDownloadPolicy(policy) {
  const clean = validateDownloadPolicy(policy);
  setSetting(SETTINGS_KEY, clean);
  return clean;
}

function getSafeStorage() {
  try {
    const electron = require('electron');
    if (electron && electron.safeStorage && typeof electron.safeStorage.isEncryptionAvailable === 'function') {
      return electron.safeStorage;
    }
  } catch {}
  return null;
}

function isTokenEncryptionAvailable(safeStorage) {
  return Boolean(
    safeStorage &&
    typeof safeStorage.isEncryptionAvailable === 'function' &&
    safeStorage.isEncryptionAvailable()
  );
}

function encodeStoredToken(token, safeStorage = getSafeStorage()) {
  if (isTokenEncryptionAvailable(safeStorage) && typeof safeStorage.encryptString === 'function') {
    try {
      const encrypted = safeStorage.encryptString(token);
      if (encrypted && typeof encrypted.toString === 'function') {
        return {
          token: Buffer.from(encrypted).toString('base64'),
          encrypted: true
        };
      }
    } catch {}
  }
  return { token };
}

function decodeStoredToken(stored, safeStorage = getSafeStorage()) {
  if (!stored || typeof stored.token !== 'string') return '';
  if (!stored.encrypted) return stored.token.trim();
  if (!isTokenEncryptionAvailable(safeStorage) || typeof safeStorage.decryptString !== 'function') return '';
  try {
    const decrypted = safeStorage.decryptString(Buffer.from(stored.token, 'base64'));
    return typeof decrypted === 'string' ? decrypted.trim() : '';
  } catch {
    return '';
  }
}

function getStoredHFToken(safeStorage = getSafeStorage()) {
  const stored = getSetting(HF_TOKEN_KEY);
  if (!stored || typeof stored.token !== 'string') return '';
  if (!stored.encrypted) {
    const token = stored.token.trim();
    if (!token) return '';
    const encrypted = encodeStoredToken(token, safeStorage);
    if (encrypted.encrypted) {
      setSetting(HF_TOKEN_KEY, encrypted);
    }
    return token;
  }
  return decodeStoredToken(stored, safeStorage);
}

function getHFToken(safeStorage = getSafeStorage()) {
  return getStoredHFToken(safeStorage) || process.env.HF_TOKEN || '';
}

function getHFTokenStatus(safeStorage = getSafeStorage()) {
  const stored = getStoredHFToken(safeStorage);
  if (stored) return { hasToken: true, source: 'stored' };
  if (process.env.HF_TOKEN) return { hasToken: true, source: 'env' };
  return { hasToken: false, source: 'none' };
}

function saveHFToken(token, safeStorage = getSafeStorage()) {
  const clean = String(token || '').trim();
  if (!clean) {
    deleteSetting(HF_TOKEN_KEY);
    return getHFTokenStatus(safeStorage);
  }
  setSetting(HF_TOKEN_KEY, encodeStoredToken(clean, safeStorage));
  return getHFTokenStatus(safeStorage);
}

function clearHFToken() {
  deleteSetting(HF_TOKEN_KEY);
  return getHFTokenStatus();
}

function normalizeModelRoots(value) {
  const input = Array.isArray(value) ? value : [];
  const roots = [];
  const seen = new Set();
  for (const item of input) {
    const root = String(item || '').trim();
    if (root.includes('\0')) throw badRequest('Model root contains invalid characters');
    if (!root) continue;
    if (!path.isAbsolute(root)) throw badRequest('Model root must be an absolute path');
    const resolved = path.resolve(root);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    roots.push(resolved);
  }
  return roots;
}

function getModelRoots() {
  const stored = getSetting(MODEL_ROOTS_KEY);
  const roots = normalizeModelRoots(stored?.roots || []);
  if (roots.length) return roots;

  const legacy = getSetting(LEGACY_HF_DOWNLOAD_ROOT_KEY);
  return normalizeModelRoots(legacy?.root ? [legacy.root] : []);
}

function saveModelRoots(roots) {
  const clean = normalizeModelRoots(roots);
  setSetting(MODEL_ROOTS_KEY, { roots: clean });
  deleteSetting(LEGACY_HF_DOWNLOAD_ROOT_KEY);
  return clean;
}

function getPrimaryModelRoot() {
  return getModelRoots()[0] || '';
}

module.exports = {
  defaultDownloadPolicy,
  parseSpeed,
  validateDownloadPolicy,
  getDownloadPolicy,
  saveDownloadPolicy,
  getHFToken,
  getHFTokenStatus,
  saveHFToken,
  clearHFToken,
  getModelRoots,
  saveModelRoots,
  getPrimaryModelRoot
};
