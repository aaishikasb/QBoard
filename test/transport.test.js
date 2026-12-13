'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const test = require('node:test');
const { connect, discover } = require('../lib/transport');

// Run tiny stand-ins through actual process pipes, without contacting a board.
function fakeTransport(t, respond) {
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    assert.ok(!options.shell);
    const script = respond(file, args);
    return spawn(process.execPath, ['-e', script], options);
  });
}

function output(text) {
  return 'process.stdout.write(' + JSON.stringify(text) + ')';
}

const uno = output('Arduino UnoQ\0\nuno-kit\nArduino App CLI version 0.7.1\ndaemon version: 0.7.0\n');

test('discovery pins each probe by serial and ignores unrelated or offline devices', async t => {
  const devices = {
    Q1: uno,
    Q2: output('Arduino VENTUNO Q arduino,monza qcom,qcs8275\nvent-kit\n0.9.0-beta.2\n'),
    phone: output('Other Hardware\nandroid\n1.0.0\n'),
  };
  const probes = [];
  fakeTransport(t, (file, args) => {
    assert.equal(file, '/custom path/adb');
    if (args[0] === 'devices') {
      assert.deepEqual(args, ['devices', '-l']);
      return output('List of devices attached\nQ1\tdevice usb:1-1\nQ2 device\nQ3 unauthorized\nQ4 offline\nphone device\n');
    }
    probes.push(args[1]);
    assert.deepEqual(args.slice(0, 4), ['-s', args[1], 'shell', '-T']);
    assert.match(args[4], /\/proc\/device-tree\/model/);
    return devices[args[1]];
  });
  assert.deepEqual(await discover({ adb: '/custom path/adb' }), [
    { id: 'usb:Q1', model: 'UNO Q', host: 'uno-kit', version: '0.7.1' },
    { id: 'usb:Q2', model: 'VENTUNO Q', host: 'vent-kit', version: '0.9.0-beta.2' },
  ]);
  assert.deepEqual(probes.sort(), ['Q1', 'Q2', 'phone']);
});

test('SSH preserves host key checking, binary input and separate line streams', async t => {
  const binary = Buffer.from([0, 1, 255, 13, 10, 8]);
  fakeTransport(t, (file, args) => {
    assert.equal(file, 'ssh');
    assert.ok(args.includes('BatchMode=yes'));
    assert.ok(!args.some(arg => arg.includes('StrictHostKeyChecking=no')));
    assert.equal(args.at(-2), 'arduino@host.local');
    if (args.at(-1).includes('device-tree')) return uno;
    assert.equal(args.at(-1), 'export TMPDIR=/tmp; upload');
    return 'process.stdin.on("data", b => process.stdout.write(b.toString("hex"))).on("end", () => console.error("accepted"))';
  });
  const board = await connect('ssh:arduino@host.local');
  const rows = [];
  const result = await board.exec('upload', {
    input: Readable.from([binary]),
    onLine: (line, stream) => rows.push([line, stream]),
  });
  assert.equal(result.stdout, binary.toString('hex'));
  assert.deepEqual(rows.sort(), [[binary.toString('hex'), 'stdout'], ['accepted', 'stderr']]);
});

test('invalid targets never launch a local command', async t => {
  fakeTransport(t, () => assert.fail('spawn called'));
  for (const id of ['usb:', 'ssh:-ProxyCommand=foo', 'ssh:user@a b', 'usb:a;ls']) {
    await assert.rejects(connect(id), { code: 'INVALID_TARGET' });
  }
});

test('raw debug stream supports binary stdin and stdout', async t => {
  fakeTransport(t, (_, args) => args.at(-1).includes('device-tree') ? uno : 'process.stdin.pipe(process.stdout)');
  const board = await connect('usb:Q1');
  const proc = board.spawn('debug');
  const data = [];
  proc.stdout.on('data', chunk => data.push(chunk));
  const bytes = Buffer.from([0, 255, 65, 10, 13, 0]);
  proc.stdin.end(bytes);
  const [code] = await once(proc, 'close');
  assert.equal(code, 0);
  assert.deepEqual(Buffer.concat(data), bytes);
});

test('abort, timeout and early upload rejection propagate as errors', async t => {
  fakeTransport(t, (_, args) => {
    const command = args.at(-1);
    if (command.includes('device-tree')) return uno;
    if (command.endsWith('upload')) return 'console.error("Refusing unmanaged app"); process.exitCode=5';
    return 'setInterval(() => {}, 1000)';
  });
  const board = await connect('usb:Q1');
  const controller = new AbortController();
  const pending = board.exec('logs', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: 'ABORT_ERR' });
  await assert.rejects(board.exec('logs', { timeout: 30 }), { code: 'ETIMEDOUT' });
  await assert.rejects(board.exec('upload', { input: Buffer.alloc(4 * 1024 * 1024) }), {
    code: 'REMOTE_ERROR', exitCode: 5, message: 'Refusing unmanaged app',
  });
});
