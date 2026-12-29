const fs = require('fs');
const { spawn } = require('child_process');
const { getAria2Binary } = require('./system');

const OUTPUT_BUFFER_LIMIT = 4000;

function maskToken(text, token) {
  if (!text || !token) return text || '';
  return String(text).split(token).join('[HF_TOKEN]');
}

function appendToOutputBuffer(buffer, chunk, limit = OUTPUT_BUFFER_LIMIT) {
  return `${buffer}${chunk}`.slice(-limit);
}

function unitToBytes(value, unit) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const normalized = String(unit || '').toLowerCase();
  if (normalized.startsWith('p')) return n * 1024 * 1024 * 1024 * 1024 * 1024;
  if (normalized.startsWith('t')) return n * 1024 * 1024 * 1024 * 1024;
  if (normalized.startsWith('g')) return n * 1024 * 1024 * 1024;
  if (normalized.startsWith('m')) return n * 1024 * 1024;
  if (normalized.startsWith('k')) return n * 1024;
  return n;
}

function speedLimitToBytes(value) {
  const match = String(value ?? '0').trim().match(/^(\d+(?:\.\d+)?)\s*([KMG]?)(?:B|iB)?$/i);
  if (!match) throw new Error(`Invalid download speed limit: ${value}`);
  const bytes = Math.round(unitToBytes(match[1], `${match[2]}B`));
  if (!Number.isSafeInteger(bytes)) throw new Error(`Invalid download speed limit: ${value}`);
  return bytes;
}

function parseAria2Progress(text) {
  const lines = String(text || '').split(/\r?\n/).filter((line) => line.includes('[#') || line.includes('DL:'));
  const line = lines.at(-1) || '';
  const unit = '(?:[KMGTPE]?i?B|B)';
  const speedMatch = line.match(new RegExp(`DL:([0-9.]+)\\s*(${unit})`, 'i'));
  const progressMatch = line.match(/\((\d+)%\)/);
  const downloadedMatch = line.match(new RegExp(`([0-9.]+)\\s*(${unit})\\/([0-9.]+)\\s*(${unit})\\s*\\((\\d+)%\\)`, 'i'));
  const progress = {};

  if (speedMatch) {
    progress.speedBps = Math.round(unitToBytes(speedMatch[1], speedMatch[2]));
  }
  if (progressMatch) {
    progress.percent = Number(progressMatch[1]);
  }
  if (downloadedMatch) {
    progress.downloaded = Math.round(unitToBytes(downloadedMatch[1], downloadedMatch[2]));
    progress.size = Math.round(unitToBytes(downloadedMatch[3], downloadedMatch[4]));
    progress.percent = Number(downloadedMatch[5]);
  }

  return Object.keys(progress).length ? progress : null;
}

function parseAria2Phase(text) {
  const lines = String(text || '').split(/\r?\n/);
  let phase = null;
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (!lower.trim()) continue;
    if (/\ballocat(?:ed|e|ing|ion)\b/.test(lower)) {
      phase = 'allocating';
    } else if (/\bretry(?:ing)?\b|\brestarting download\b|\bdownload aborted\b/.test(lower)) {
      phase = 'retrying';
    } else if (/\bconnecting\b|\btls handshake\b|\bresolving host\b|\bname resolution\b/.test(lower)) {
      phase = 'connecting';
    } else if (line.includes('[#') || /(?:^|\s)dl:/i.test(line)) {
      phase = 'downloading';
    }
  }
  return phase;
}

function httpStatusFromMessage(message) {
  const text = String(message || '');
  const patterns = [
    /\bstatus\s*=\s*(\d{3})\b/i,
    /\bstatus\s+(\d{3})\b/i,
    /\bHTTP(?:\/\d(?:\.\d)?)?\s+(\d{3})\b/i,
    /\bresponse\s+status\s+is\s+(\d{3})\b/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1]);
  }
  return null;
}

const TERMINAL_ARIA2_EXIT_CODES = new Map([
  [3, 'Download resource not found'],
  [4, 'Download resource not found after maximum file-not-found retries'],
  [9, 'Not enough disk space'],
  [11, 'The same file is already being downloaded'],
  [13, 'The output file already exists'],
  [14, 'Could not rename the output file'],
  [15, 'Could not open the existing output file'],
  [16, 'Could not create or truncate the output file'],
  [17, 'File I/O error'],
  [18, 'Could not create the output directory'],
  [23, 'Too many redirects'],
  [24, 'HTTP authorization failed'],
  [28, 'Invalid aria2c option or argument']
]);

function classifyDownloadFailure(message, file, context = {}) {
  const status = httpStatusFromMessage(message);
  const url = String(file?.url || '');
  const text = String(message || '').toLowerCase();
  const isHuggingFace = /(^|\.)huggingface\.co\//i.test(url);
  const authFailure = status === 401 || status === 403;

  if (context.childError) {
    return {
      httpStatus: status,
      nonRetryable: true,
      error: message || 'aria2c failed to start. Make sure aria2c is installed and available in PATH.'
    };
  }

  if (status === 404 || status === 410) {
    return {
      httpStatus: status,
      nonRetryable: true,
      error: `Download not found (HTTP ${status}). Check that the URL is correct and still available.\n\n${message}`
    };
  }

  if (authFailure) {
    const hint = isHuggingFace
      ? 'Hugging Face access denied. If this is a gated repo, open the repo in your browser, agree/request access with the same account, save a valid HF token in Settings, then resume the job.'
      : 'Download access denied. Check authentication or permissions.';
    return {
      httpStatus: status,
      nonRetryable: true,
      error: `${hint}\n\n${message}`
    };
  }

  if (isHuggingFace && /\b(gated|restricted|access request|terms|license|unauthorized|forbidden)\b/i.test(text)) {
    return {
      httpStatus: status,
      nonRetryable: true,
      error: `Hugging Face gated repo access is required. Open the repo in your browser, agree/request access with the same account, save a valid HF token in Settings, then resume the job.\n\n${message}`
    };
  }

  const exitCode = Number(context.code);
  if (Number.isInteger(exitCode) && TERMINAL_ARIA2_EXIT_CODES.has(exitCode)) {
    return {
      httpStatus: status,
      nonRetryable: true,
      error: `${TERMINAL_ARIA2_EXIT_CODES.get(exitCode)} (aria2c exit code ${exitCode}).\n\n${message}`
    };
  }

  return { httpStatus: status, nonRetryable: false, error: message };
}

function connectionsPerFile(options = {}) {
  const value = Number(options.connectionsPerFile);
  if (!Number.isInteger(value)) return 4;
  return Math.min(16, Math.max(1, value));
}

function buildAria2Args(file, options = {}) {
  const maxDownloadSpeedBytes = speedLimitToBytes(options.maxDownloadSpeed);
  const hasDownloadLimit = maxDownloadSpeedBytes > 0;
  const lowestSpeedLimit = String(options.lowestSpeedLimit || '50K');
  const lowestSpeedLimitBytes = speedLimitToBytes(lowestSpeedLimit);
  const effectiveLowestSpeedLimit = hasDownloadLimit && maxDownloadSpeedBytes <= lowestSpeedLimitBytes
    ? '0'
    : lowestSpeedLimit;
  const connections = connectionsPerFile(options);
  const args = [
    '-c',
    `--file-allocation=${options.fileAllocation || 'none'}`,
    '--summary-interval=1',
    '--auto-file-renaming=false',
    '--allow-overwrite=true',
    '--max-tries=0',
    `--retry-wait=${options.retryWait || 10}`,
    `--timeout=${options.timeout || 60}`,
    `--lowest-speed-limit=${effectiveLowestSpeedLimit}`,
    '-x',
    String(connections),
    '-s',
    String(connections),
    '--min-split-size=4M',
    '-d',
    file.output_dir,
    '-i',
    '-'
  ];

  if (hasDownloadLimit) {
    args.push(`--max-download-limit=${maxDownloadSpeedBytes}`);
  }

  return args;
}

function isHuggingFaceHttpsUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || ''));
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port) return false;
  const hostname = parsed.hostname.toLowerCase();
  return hostname === 'huggingface.co' || hostname.endsWith('.huggingface.co');
}

function buildAria2Input(file, token = '') {
  const url = String(file?.url || '');
  if (!url || /[\r\n]/.test(url)) {
    throw new Error('Download URL is invalid for the aria2c input file');
  }
  const outputName = String(file?.output_name || '');
  if (!outputName || /[\r\n]/.test(outputName)) {
    throw new Error('Output file name is invalid for the aria2c input file');
  }
  const cleanToken = String(token || '');
  if (/[\r\n]/.test(cleanToken)) {
    throw new Error('Hugging Face token contains invalid characters');
  }

  const lines = [url, `  out=${outputName}`];
  if (cleanToken && isHuggingFaceHttpsUrl(url)) {
    lines.push(`  header=Authorization: Bearer ${cleanToken}`);
  }
  return `${lines.join('\n')}\n`;
}

function runAria2(file, options = {}) {
  return runTransfer(file, options);
}

function runTransfer(file, options, remote) {
  const tokenAllowed = isHuggingFaceHttpsUrl(file?.url);
  const token = tokenAllowed
    ? (typeof options.getToken === 'function' ? options.getToken() : options.token)
    : '';

  let args;
  let input;
  try {
    if (!remote) fs.mkdirSync(file.output_dir, { recursive: true });
    args = buildAria2Args(file, options);
    input = buildAria2Input(file, token);
  } catch (error) {
    return {
      child: null,
      promise: Promise.resolve({ ok: false, error: error.message, nonRetryable: true })
    };
  }

  const binary = remote ? 'ssh' : options.aria2Binary || getAria2Binary();
  if (!binary) {
    return {
      child: null,
      promise: Promise.resolve({
        ok: false,
        error: 'aria2c was not found. Install aria2 and make sure aria2c is available.',
        childError: true,
        nonRetryable: true
      })
    };
  }

  const child = remote ? remote(args) : spawn(binary, args, {
    stdio: ['pipe', 'pipe', 'pipe']
  });
  child.stdin.on('error', () => {});
  child.stdin.end(input);

  let stderr = '';
  let stdout = '';

  child.stdout.on('data', (chunk) => {
    const text = maskToken(chunk.toString(), token);
    const progress = parseAria2Progress(text);
    const phase = parseAria2Phase(text);
    if ((progress || phase) && typeof options.onProgress === 'function') {
      options.onProgress({ ...(progress || {}), ...(phase ? { phase } : {}) });
    }
    stdout = appendToOutputBuffer(stdout, text);
  });

  child.stderr.on('data', (chunk) => {
    const text = maskToken(chunk.toString(), token);
    const phase = parseAria2Phase(text);
    if (phase && typeof options.onProgress === 'function') {
      options.onProgress({ phase });
    }
    stderr = appendToOutputBuffer(stderr, text);
  });

  const promise = new Promise((resolve) => {
    child.on('error', (error) => {
      resolve({
        ok: false,
        error: maskToken(error.message, token),
        childError: true,
        nonRetryable: true
      });
    });
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve({ ok: true });
        return;
      }
      const message = stderr || stdout || `aria2c exited with code ${code || 'none'} signal ${signal || 'none'}`;
      if (remote && code === 255) {
        resolve({ ok: false, code, error: `SSH connection failed: ${maskToken(message.trim(), token)}` });
        return;
      }
      const failure = classifyDownloadFailure(maskToken(message.trim(), token), file, { code, signal });
      resolve({ ok: false, ...failure, code, signal });
    });
  });

  return { child, promise };
}

module.exports = {
  runAria2,
  runTransfer,
  buildAria2Args,
  buildAria2Input,
  isHuggingFaceHttpsUrl,
  speedLimitToBytes,
  maskToken,
  appendToOutputBuffer,
  parseAria2Progress,
  parseAria2Phase,
  classifyDownloadFailure
};
