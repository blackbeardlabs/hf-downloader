const fs = require('fs');
const os = require('os');
const path = require('path');
const { after, test } = require('node:test');
const assert = require('node:assert/strict');

const {
  findNativeModules,
  parseArgs,
  validateNativePackage
} = require('../scripts/validate-native-package');
const { runSmoke } = require('../scripts/smoke-electron');

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-packaging-scripts-'));
  tempDirs.push(dir);
  return dir;
}

function linuxX64Module() {
  const binary = Buffer.alloc(20);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(binary);
  binary.writeUInt16LE(0x3e, 18);
  return binary;
}

test('findNativeModules finds packaged better-sqlite3 binaries recursively', () => {
  const dist = tempDir();
  const modulePath = path.join(
    dist,
    'linux-unpacked',
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'better-sqlite3',
    'build',
    'Release',
    'better_sqlite3.node'
  );
  fs.mkdirSync(path.dirname(modulePath), { recursive: true });
  fs.writeFileSync(modulePath, linuxX64Module());

  assert.deepEqual(findNativeModules(dist), [modulePath]);
});

test('validateNativePackage accepts matching binaries and rejects mismatches', () => {
  const dist = tempDir();
  const modulePath = path.join(dist, 'better_sqlite3.node');
  fs.writeFileSync(modulePath, linuxX64Module());
  const originalLog = console.log;
  console.log = () => {};
  try {
    assert.deepEqual(validateNativePackage({ dist, platform: 'linux', arch: 'x64' }), [modulePath]);
    assert.throws(
      () => validateNativePackage({ dist, platform: 'linux', arch: 'arm64' }),
      /Wrong packaged better-sqlite3 binary/
    );
    assert.throws(
      () => validateNativePackage({ dist: tempDir(), platform: 'linux', arch: 'x64' }),
      /No packaged better_sqlite3\.node files found/
    );
  } finally {
    console.log = originalLog;
  }
});

test('parseArgs defaults to the current host and accepts explicit targets', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.platform, process.platform);
  assert.equal(defaults.arch, process.arch);

  const explicit = parseArgs(['--dist', 'out', '--platform', 'win32', '--arch', 'x64']);
  assert.equal(explicit.dist, path.resolve('out'));
  assert.equal(explicit.platform, 'win32');
  assert.equal(explicit.arch, 'x64');
});

test('runSmoke launches the app with the smoke environment and checks exit codes', {
  skip: process.platform === 'win32'
}, async () => {
  const dir = tempDir();
  const okScript = path.join(dir, 'ok.sh');
  fs.writeFileSync(
    okScript,
    '#!/bin/sh\n[ "$HF_DOWNLOADER_SMOKE_TEST" = "1" ] || exit 2\nexit 0\n',
    { mode: 0o755 }
  );
  const failScript = path.join(dir, 'fail.sh');
  fs.writeFileSync(failScript, '#!/bin/sh\nexit 3\n', { mode: 0o755 });

  await runSmoke(okScript);
  await assert.rejects(() => runSmoke(failScript), /exit code 3/);
  await assert.rejects(() => runSmoke(path.join(dir, 'missing')), /not found/);
});
