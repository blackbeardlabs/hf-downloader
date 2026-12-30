const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function runSmoke(executable, { timeoutMs = 30000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    if (!executable || !fs.existsSync(executable)) {
      reject(new Error(`Electron executable not found: ${executable || '(not provided)'}`));
      return;
    }
    const child = spawn(executable, [], {
      env: { ...env, HF_DOWNLOADER_SMOKE_TEST: '1' },
      stdio: 'inherit',
      windowsHide: true
    });
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.on('error', (error) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (timedOut) {
        reject(new Error(`Electron smoke test timed out after ${timeoutMs}ms`));
      } else if (code !== 0) {
        reject(new Error(
          `Electron smoke test failed (${signal ? `signal ${signal}` : `exit code ${code}`})`
        ));
      } else {
        resolve();
      }
    });
  });
}

if (require.main === module) {
  const executable = process.argv[2];
  if (!executable) {
    console.error('Usage: node scripts/smoke-electron.js <path-to-executable>');
    process.exit(1);
  }
  runSmoke(path.resolve(executable))
    .then(() => console.log('Electron smoke test passed'))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}

module.exports = { runSmoke };
