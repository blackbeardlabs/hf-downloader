const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  buildAria2Args,
  buildAria2Input,
  isHuggingFaceHttpsUrl,
  runAria2,
  classifyDownloadFailure,
  parseAria2Progress,
  parseAria2Phase,
  appendToOutputBuffer
} = require('../aria2');

const file = {
  url: 'https://example.com/model.gguf',
  output_dir: '/tmp/downloads',
  output_name: 'model.gguf'
};

function writeFakeAria2Script(tmpDir) {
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
  return fakeBinary;
}

async function runWithFakeAria2(downloadFile, options) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-downloader-aria2-'));
  const captureFile = path.join(tmpDir, 'capture.json');
  const fakeBinary = writeFakeAria2Script(tmpDir);
  const previousCapture = process.env.FAKE_ARIA2_CAPTURE;
  process.env.FAKE_ARIA2_CAPTURE = captureFile;
  try {
    const { promise } = runAria2({
      output_dir: path.join(tmpDir, 'downloads'),
      ...downloadFile
    }, {
      aria2Binary: fakeBinary,
      maxDownloadSpeed: '0',
      lowestSpeedLimit: '50K',
      timeout: 5,
      retryWait: 1,
      ...options
    });
    const result = await promise;
    return {
      result,
      captured: JSON.parse(fs.readFileSync(captureFile, 'utf8'))
    };
  } finally {
    if (previousCapture === undefined) {
      delete process.env.FAKE_ARIA2_CAPTURE;
    } else {
      process.env.FAKE_ARIA2_CAPTURE = previousCapture;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('aria2 arguments default to four connections per file', () => {
  const args = buildAria2Args(file, { maxDownloadSpeed: '0', lowestSpeedLimit: '50K' });
  assert.equal(args[args.indexOf('-x') + 1], '4');
  assert.equal(args[args.indexOf('-s') + 1], '4');
  assert.equal(args.includes('--min-split-size=4M'), true);
});

test('aria2 arguments apply configured connections per file', () => {
  const args = buildAria2Args(file, {
    maxDownloadSpeed: '0',
    lowestSpeedLimit: '50K',
    connectionsPerFile: 12
  });
  assert.equal(args[args.indexOf('-x') + 1], '12');
  assert.equal(args[args.indexOf('-s') + 1], '12');
  assert.equal(args.includes('--min-split-size=4M'), true);
});

test('aria2 arguments clamp invalid connections per file values', () => {
  const lowArgs = buildAria2Args(file, { maxDownloadSpeed: '0', connectionsPerFile: 0 });
  assert.equal(lowArgs[lowArgs.indexOf('-x') + 1], '1');
  const highArgs = buildAria2Args(file, { maxDownloadSpeed: '0', connectionsPerFile: 99 });
  assert.equal(highArgs[highArgs.indexOf('-x') + 1], '16');
  const invalidArgs = buildAria2Args(file, { maxDownloadSpeed: '0', connectionsPerFile: 'fast' });
  assert.equal(invalidArgs[invalidArgs.indexOf('-x') + 1], '4');
});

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

test('aria2 stdin input carries the URL, output name, and auth header for Hugging Face URLs', () => {
  const hfFile = {
    ...file,
    url: 'https://huggingface.co/org/repo/resolve/main/model.gguf'
  };
  const input = buildAria2Input(hfFile, 'hf_stdin_test_token');
  assert.equal(
    input,
    `${hfFile.url}\n  out=${hfFile.output_name}\n  header=Authorization: Bearer hf_stdin_test_token\n`
  );
});

test('aria2 stdin input restricts the auth header to Hugging Face HTTPS hosts', () => {
  const token = 'hf_scope_test_token';
  const allowed = [
    'https://huggingface.co/org/repo/resolve/main/model.gguf',
    'https://cdn-lfs.huggingface.co/org/repo/blob',
    'https://HUGGINGFACE.CO/org/repo/resolve/main/model.gguf'
  ];
  for (const url of allowed) {
    assert.equal(isHuggingFaceHttpsUrl(url), true, url);
    const input = buildAria2Input({ ...file, url }, token);
    assert.equal(input.includes(`header=Authorization: Bearer ${token}`), true, url);
  }

  const rejected = [
    'http://huggingface.co/org/repo/resolve/main/model.gguf',
    'https://example.com/model.gguf',
    'https://huggingface.co.evil.example/model.gguf',
    'https://evil-huggingface.co/model.gguf',
    'https://huggingface.co@evil.example/model.gguf',
    'https://evil.example/?redirect=https://huggingface.co/model.gguf',
    'https://user:pass@huggingface.co/model.gguf',
    'https://huggingface.co:8443/model.gguf',
    'ftp://huggingface.co/model.gguf'
  ];
  for (const url of rejected) {
    assert.equal(isHuggingFaceHttpsUrl(url), false, url);
    const input = buildAria2Input({ ...file, url }, token);
    assert.equal(input.includes('Authorization'), false, url);
    assert.equal(input.includes(token), false, url);
  }
});

test('aria2 stdin input omits the auth header when no token is configured', () => {
  const input = buildAria2Input(file, '');
  assert.equal(input, `${file.url}\n  out=${file.output_name}\n`);
});

test('aria2 output buffers keep only the capped tail across many chunks', () => {
  let buffer = '';
  for (let index = 0; index < 500; index += 1) {
    buffer = appendToOutputBuffer(buffer, `chunk-${index}:${'x'.repeat(50)}\n`);
  }
  assert.equal(buffer.length, 4000);
  assert.equal(buffer.endsWith('chunk-499:' + 'x'.repeat(50) + '\n'), true);
  assert.equal(appendToOutputBuffer('abcdef', 'ghij', 5), 'fghij');
});

test('aria2 parses transfer phases from output', () => {
  assert.equal(parseAria2Phase('[NOTICE] Allocating disk space.\n'), 'allocating');
  assert.equal(parseAria2Phase('[NOTICE] Connecting to server\n'), 'connecting');
  assert.equal(parseAria2Phase('[ERROR] CUID#1 - Download aborted. Retrying...\n'), 'retrying');
  assert.equal(parseAria2Phase('[#1] 5% [5MiB/100MiB(5%) CN:1 DL:1MiB/s ETA:00:10\n'), 'downloading');
  assert.equal(parseAria2Phase('[NOTICE] Downloading 1 item(s)\n'), null);
});

test('aria2 parses full progress lines and ignores timestamp-only lines', () => {
  const progress = parseAria2Progress('[#1] 5% [5MiB/100MiB(5%) CN:1 DL:1MiB/s ETA:00:10\n');
  assert.deepEqual(progress, {
    speedBps: 1048576,
    percent: 5,
    downloaded: 5242880,
    size: 104857600
  });
  assert.equal(parseAria2Progress('12/29 12:00:00 NOTICE no progress here'), null);
});

test('aria2 parses a stalled DL:0B progress line as zero speed', () => {
  const progress = parseAria2Progress('[#1] 10% [10MiB/100MiB(10%) CN:1 DL:0B ETA:10s');
  assert.equal(progress.speedBps, 0);
  assert.equal(progress.percent, 10);
});

test('aria2 classifies HTTP 404 and 410 as non-retryable', () => {
  for (const status of [404, 410]) {
    const result = classifyDownloadFailure(`HTTP ${status} error`, file);
    assert.equal(result.nonRetryable, true, String(status));
    assert.equal(result.httpStatus, status);
  }
});

test('aria2 classifies terminal exit codes as non-retryable', () => {
  for (const code of [3, 9, 16, 18, 24, 28]) {
    const result = classifyDownloadFailure('aria2c failed', file, { code });
    assert.equal(result.nonRetryable, true, String(code));
    assert.match(result.error, new RegExp(`aria2c exit code ${code}`));
  }
});

test('aria2 classifies child process errors as non-retryable', () => {
  const result = classifyDownloadFailure('spawn aria2c ENOENT', file, { childError: true });
  assert.equal(result.nonRetryable, true);
});

test('aria2 keeps transient failures retryable', () => {
  const cases = [
    ['HTTP 500 internal error', 22],
    ['timeout', 2],
    ['network problem', 6]
  ];
  for (const [message, code] of cases) {
    const result = classifyDownloadFailure(message, file, { code });
    assert.equal(result.nonRetryable, false, message);
  }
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
  const token = 'hf_secret_spawn_test_token';
  const { result, captured } = await runWithFakeAria2({
    url: 'https://huggingface.co/org/repo/resolve/main/model.gguf',
    output_name: 'model.gguf'
  }, {
    getToken: () => token
  });

  assert.equal(result.ok, true);
  assert.equal(captured.args.some((arg) => arg.includes(token)), false);
  assert.equal(captured.args.some((arg) => /authorization/i.test(arg)), false);
  assert.equal(captured.input.includes(`header=Authorization: Bearer ${token}`), true);
  assert.equal(captured.input.split('\n')[0], 'https://huggingface.co/org/repo/resolve/main/model.gguf');
});

test('runAria2 does not read or send the HF token for third-party URLs', { skip: process.platform === 'win32' }, async () => {
  const token = 'hf_secret_third_party_token';
  let getTokenCalls = 0;
  const { result, captured } = await runWithFakeAria2({
    url: 'https://example.com/model.gguf',
    output_name: 'model.gguf'
  }, {
    getToken: () => {
      getTokenCalls += 1;
      return token;
    }
  });

  assert.equal(result.ok, true);
  assert.equal(getTokenCalls, 0);
  assert.equal(captured.args.some((arg) => arg.includes(token)), false);
  assert.equal(captured.input.includes('Authorization'), false);
  assert.equal(captured.input.includes(token), false);
});
