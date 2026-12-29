const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const childProcess = require('child_process');
const { buildSshArgs, pidfilePath, buildRemoteAria2Command, runRemoteAria2, testHost } = require('../ssh');

const host = { ssh_host: 'box.example', ssh_user: 'user', ssh_port: 2222, ssh_key: "my keys/user's key" };

test('SSH arguments keep identity paths intact and support the default user', () => {
  assert.deepEqual(buildSshArgs(host, 'command'), [
    '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10',
    '-p', '2222', '-i', host.ssh_key, 'user@box.example', 'command'
  ]);
  assert.deepEqual(buildSshArgs({ ssh_host: 'box' }, 'test').slice(-4), ['-p', '22', 'box', 'test']);
  assert.deepEqual(buildSshArgs({ ...host, ssh_user: '-x' }, 'test').slice(-3), ['--', '-x@box.example', 'test']);
});

test('remote command uses a unique pidfile and quotes each shell layer', () => {
  const pidfile = pidfilePath();
  assert.match(pidfile, /^\/tmp\/hf-downloader-[a-f0-9-]+\.pid$/);
  assert.notEqual(pidfilePath(), pidfile);
  assert.throws(() => pidfilePath('../bad'));
  const command = buildRemoteAria2Command(['-d', "my dir/a'b"], pidfile);
  assert.ok(command.startsWith("sh -c '"));
  assert.ok(command.includes(pidfile));
  assert.ok(command.includes("my dir/a"));
  assert.ok(!command.includes("a'b"));
  assert.match(command, /rm -f/);
});

const hasShell = childProcess.spawnSync('sh', ['-c', 'exit 0']).status === 0;
test('POSIX wrapper preserves stdin, literal arguments, exit status and removes the pidfile', { skip: !hasShell }, () => {
  const pidfile = pidfilePath();
  const destination = "a dir/'file; echo $(echo bad) $HOME";
  const command = buildRemoteAria2Command(['-d', destination], pidfile);
  const fake = 'aria2c() { printf "%s\\n" "$2"; cat; return 9; }';
  const script = command.replace("sh -c '", `sh -c '${fake}\n`);
  const result = childProcess.spawnSync('sh', ['-c', `${script}\ncode=$?; test ! -f ${pidfile} || exit 99; exit "$code"`], {
    input: 'from stdin\n', encoding: 'utf8', timeout: 5000
  });
  assert.equal(result.status, 9, result.stderr);
  assert.equal(result.stdout, `${destination}\nfrom stdin\n`);
});

test('SSH transfer masks tokens, parses progress, stops remotely and reports connection failures', async (t) => {
  const token = 'hf_secret';
  const file = { output_dir: '/models', output_name: 'a', url: 'https://huggingface.co/a' };
  const fake = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true
  });
  const spawn = t.mock.method(childProcess, 'spawn', () => fake);
  const exec = t.mock.method(childProcess, 'execFile', () => ({ stdin: new PassThrough() }));
  let speed;
  const { child, promise } = runRemoteAria2(host, file, {
    token, onProgress: (progress) => { speed = progress.speedBps; }
  });
  const [binary, args] = spawn.mock.calls[0].arguments;
  assert.equal(binary, 'ssh');
  assert.ok(!args.join(' ').includes(token));
  assert.ok(!args.join(' ').includes(file.url));
  assert.equal(child.stdin.read().toString(), `${file.url}\n  out=a\n  header=Authorization: Bearer ${token}\n`);
  child.stdout.write('[#a DL:1KiB]');
  assert.equal(speed, 1024);
  child.kill('SIGTERM');
  const stop = exec.mock.calls[0].arguments[1].at(-1);
  assert.match(stop, /kill -TERM/);
  assert.ok(stop.includes(args.at(-1).match(/\/tmp\/hf-downloader-[\w-]+\.pid/)[0]));
  child.stderr.write(`failure ${token}`);
  child.emit('close', 255);
  const result = await promise;
  assert.match(result.error, /SSH connection failed/);
  assert.ok(!result.error.includes(token));
});

test('SSH test runs the version command with a timeout', async (t) => {
  t.mock.method(childProcess, 'execFile', (binary, args, options, callback) => {
    assert.equal(binary, 'ssh');
    assert.equal(args.at(-1), 'aria2c --version');
    assert.equal(options.timeout, 10000);
    callback(null, 'aria2 version 1\n', '');
    return { stdin: new PassThrough() };
  });
  assert.deepEqual(await testHost(host), { ok: true, output: 'aria2 version 1' });
});
