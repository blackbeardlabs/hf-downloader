const path = require('path');
const { badRequest } = require('./errors');

function assertSafeTargetDir(input) {
  if (!input || typeof input !== 'string') {
    throw badRequest('targetDir is required');
  }
  if (input.includes('\0')) {
    throw badRequest('targetDir contains invalid characters');
  }
  const normalized = path.resolve(input);
  if (!path.isAbsolute(normalized)) {
    throw badRequest('targetDir must be an absolute path');
  }
  return normalized;
}

function safeRelativePath(input) {
  const raw = String(input || '').replaceAll('\\', '/').trim();
  if (!raw || raw.includes('\0')) {
    throw badRequest('relative path is invalid');
  }
  const normalized = path.posix.normalize(raw);
  if (normalized === '.' || normalized.startsWith('../') || normalized === '..' || path.posix.isAbsolute(normalized)) {
    throw badRequest(`unsafe relative path: ${input}`);
  }
  return normalized;
}

function splitOutput(targetDir, relativePath, remote = false) {
  const safeRel = safeRelativePath(relativePath);
  const outputName = path.posix.basename(safeRel);
  const relDir = path.posix.dirname(safeRel);
  if (remote) {
    const outputDir = relDir === '.' ? targetDir : path.posix.join(targetDir, relDir);
    return { relativePath: safeRel, outputDir, outputName };
  }
  const outputDir = relDir === '.'
    ? targetDir
    : path.resolve(targetDir, ...relDir.split('/'));
  const finalPath = path.resolve(outputDir, outputName);
  const rootWithSep = targetDir.endsWith(path.sep) ? targetDir : `${targetDir}${path.sep}`;
  if (finalPath !== targetDir && !finalPath.startsWith(rootWithSep)) {
    throw badRequest('output path escapes targetDir');
  }
  return { relativePath: safeRel, outputDir, outputName };
}

function filenameFromUrl(url, index) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw badRequest(`invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw badRequest(`Unsupported URL protocol: ${parsed.protocol}. Use http:// or https://.`);
  }
  let name = '';
  try {
    name = decodeURIComponent(path.posix.basename(parsed.pathname || ''));
  } catch {
    throw badRequest(`invalid URL: ${url}`);
  }
  name = name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!name || name === '.' || name === '..') {
    name = `download-${String(index + 1).padStart(3, '0')}`;
  }
  return safeRelativePath(name);
}

module.exports = {
  assertSafeTargetDir,
  safeRelativePath,
  splitOutput,
  filenameFromUrl
};
