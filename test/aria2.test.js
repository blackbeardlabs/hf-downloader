const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { buildAria2Args, buildAria2Input, runAria2 } = require('../aria2');

const file = {
  url: 'https://example.com/model.gguf',
  output_dir: '/tmp/downloads',
  output_name: 'model.gguf'
};

test('aria2 arguments omit the speed cap when downloads are unlimited', () => {
  const args = buildAria2Args(file, { maxDownloadSpeed: '0', lowestSpeedLimit: '50K' });
  assert.equal(args.includes('--file-allocation=none'), true);
  assert.equal(args.includes('--max-download-limit=0'), false);
  assert.equal(args.includes('--lowest-speed-limit=50K'), true);
});

test('aria2 arguments allow overriding file allocation method', () => {
  const args = buildAria2Args(file, { fileAllocation: 'trunc' });
  assert.equal(args.includes('--file-allocation=trunc'), true);
});

test('aria2 arguments apply the speed cap and preserve a lower built-in cutoff', () => {
  const args = buildAria2Args(file, { maxDownloadSpeed: '10M', lowestSpeedLimit: '50K' });
  assert.equal(args.includes('--max-download-limit=10485760'), true);
  assert.equal(args.includes('--lowest-speed-limit=50K'), true);
});

test('aria2 arguments disable a built-in low-speed cutoff that conflicts with the cap', () => {
  const args = buildAria2Args(file, { maxDownloadSpeed: '20K', lowestSpeedLimit: '50K' });
  assert.equal(args.includes('--max-download-limit=20480'), true);
  assert.equal(args.includes('--lowest-speed-limit=0'), true);
});

test('aria2 arguments convert G values to portable byte-per-second limits', () => {
  const args = buildAria2Args(file, { maxDownloadSpeed: '1G' });
  assert.equal(args.includes('--max-download-limit=1073741824'), true);
});

test('aria2 arguments read input from stdin and contain no URL or auth header', () => {
  const token = 'hf_secret_argv_test_token';
  const args = buildAria2Args(file, { maxDownloadSpeed: '0', lowestSpeedLimit: '50K' });
  assert.deepEqual(args.slice(-4), ['-d', file.output_dir, '-i', '-']);
  assert.equal(args.includes('-o'), false);
  assert.equal(args.some((arg) => arg.includes(token)), false);
  assert.equal(args.some((arg) => /authorization/i.test(arg)), false);
  assert.equal(args.some((arg) => arg.includes(file.url)), false);
});

test('aria2 stdin input carries the URL, output name, and auth header', () => {
  const input = buildAria2Input(file, 'hf_stdin_test_token');
  assert.equal(
    input,
    `${file.url}\n  out=${file.output_name}\n  header=Authorization: Bearer hf_stdin_test_token\n`
  );
});

test('aria2 stdin input omits the auth header when no token is configured', () => {
  const input = buildAria2Input(file, '');
  assert.equal(input, `${file.url}\n  out=${file.output_name}\n`);
});

test('aria2 stdin input rejects newlines in fields', () => {
  assert.throws(
    () => buildAria2Input({ ...file, url: 'https://example.com/a\n  header=X-Evil: 1' }, 'hf_token'),
    /Download URL is invalid/
  );
  assert.throws(
    () => buildAria2Input({ ...file, output_name: 'model.gguf\n  dir=/tmp' }, 'hf_token'),
    /Output file name is invalid/
  );
  assert.throws(
    () => buildAria2Input(file, 'hf_token\n  header=X-Evil: 1'),
    /token contains invalid characters/
  );
});

test('runAria2 keeps the HF token out of spawned CLI arguments', { skip: process.platform === 'win32' }, async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-aria2-'));
  const captureFile = path.join(tmpDir, 'capture.json');
  const fakeBinary = path.join(tmpDir, 'aria2c');
  fs.writeFileSync(fakeBinary, `#!/usr/bin/env node
const fs = require('fs');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  fs.writeFileSync(process.env.FAKE_ARIA2_CAPTURE, JSON.stringify({ args: process.argv.slice(2), input }));
  process.exit(0);
});
`, { mode: 0o755 });

  const previousCapture = process.env.FAKE_ARIA2_CAPTURE;
  process.env.FAKE_ARIA2_CAPTURE = captureFile;
  try {
    const token = 'hf_secret_spawn_test_token';
    const { promise } = runAria2({
      url: 'https://huggingface.co/org/repo/resolve/main/model.gguf',
      output_dir: path.join(tmpDir, 'downloads'),
      output_name: 'model.gguf'
    }, {
      aria2Binary: fakeBinary,
      getToken: () => token,
      maxDownloadSpeed: '0',
      lowestSpeedLimit: '50K',
      timeout: 5,
      retryWait: 1
    });

    const result = await promise;
    assert.equal(result.ok, true);
    const captured = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
    assert.equal(captured.args.some((arg) => arg.includes(token)), false);
    assert.equal(captured.args.some((arg) => /authorization/i.test(arg)), false);
    assert.equal(captured.input.includes(`header=Authorization: Bearer ${token}`), true);
    assert.equal(captured.input.split('\n')[0], 'https://huggingface.co/org/repo/resolve/main/model.gguf');
  } finally {
    if (previousCapture === undefined) {
      delete process.env.FAKE_ARIA2_CAPTURE;
    } else {
      process.env.FAKE_ARIA2_CAPTURE = previousCapture;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
