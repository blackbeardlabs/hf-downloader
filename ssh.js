const childProcess = require('child_process');
const { randomUUID } = require('crypto');
const { runTransfer } = require('./aria2');

function buildSshArgs(host, command) {
  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=10',
    '-p', String(host.ssh_port ?? 22)
  ];
  if (host.ssh_key) args.push('-i', host.ssh_key);
  const destination = host.ssh_user ? `${host.ssh_user}@${host.ssh_host}` : host.ssh_host;
  if (destination.startsWith('-')) args.push('--');
  return [...args, destination, command];
}

function quote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function pidfilePath(id = randomUUID()) {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Invalid transfer ID');
  return `/tmp/hf-downloader-${id}.pid`;
}

function buildRemoteAria2Command(args, pidfile) {
  // Keep a supervising shell for cleanup. Explicit stdin redirection prevents
  // a background process from reading /dev/null in a non-interactive shell.
  const script = [
    `pidfile=${quote(pidfile)}`,
    'umask 077',
    'set -C',
    ': > "$pidfile" || exit 1',
    'trap \'rm -f "$pidfile"\' EXIT',
    'trap \'kill -TERM "$pid" 2>/dev/null; exit 1\' HUP INT TERM',
    'exec 3<&0',
    `aria2c ${args.map(quote).join(' ')} <&3 &`,
    'pid=$!',
    'echo "$pid" >> "$pidfile"',
    'wait "$pid"'
  ].join('\n');
  return `sh -c ${quote(script)}`;
}

function runRemoteAria2(host, file, options = {}) {
  const pidfile = pidfilePath();
  return runTransfer(file, options, (args) => {
    const command = buildRemoteAria2Command(args, pidfile);
    const child = childProcess.spawn('ssh', buildSshArgs(host, command));
    const killLocal = child.kill.bind(child);
    child.kill = (signal = 'SIGTERM') => {
      if (child.exitCode != null || child.signalCode != null) return false;
      const force = signal === 'SIGKILL';
      const stop = [
        `pidfile=${quote(pidfile)}`,
        'i=0',
        'while [ ! -s "$pidfile" ] && [ "$i" -lt 3 ]; do sleep 1; i=$((i+1)); done',
        'read -r pid < "$pidfile" || exit 1',
        'case "$pid" in ""|*[!0-9]*|0|1) exit 1;; esac',
        `kill -${force ? 'KILL' : 'TERM'} "$pid" 2>/dev/null`
      ].join('\n');
      // Keep the original SSH channel open until the supervisor has reaped aria2.
      childProcess.execFile('ssh', buildSshArgs(host, `sh -c ${quote(stop)}`), { timeout: 10000 }, (error) => {
        if (error && child.exitCode == null && child.signalCode == null) killLocal(signal);
      }).stdin.end();
      if (force) killLocal(signal);
      return true;
    };
    return child;
  });
}

function testHost(host) {
  return new Promise((resolve) => {
    childProcess.execFile('ssh', buildSshArgs(host, 'aria2c --version'), { timeout: 10000 }, (error, stdout, stderr) => {
      if (!error) return resolve({ ok: true, output: stdout.trim() });
      resolve({ ok: false, error: error.killed ? 'SSH test timed out' : stderr.trim() || error.message });
    }).stdin.end();
  });
}

module.exports = { buildSshArgs, pidfilePath, buildRemoteAria2Command, runRemoteAria2, testHost };
