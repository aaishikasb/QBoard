'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Stand in for platform-tools only. The real CLI handles options, upload,
// event framing, metrics and persisted history in separate processes.
async function fakeAdb() {
  const [verb, serial, shell, mode, remote] = process.argv.slice(2);
  if (verb === 'devices') return console.log('List of devices attached\nA device\nB device');
  if (verb !== '-s' || !['A', 'B'].includes(serial) || shell !== 'shell' || mode !== '-T') {
    throw new Error('Expected an explicit board serial and a non-PTY shell.');
  }
  const modern = serial === 'B';
  const app = '/home/arduino/ArduinoApps/Demo';
  if (remote.includes('/proc/device-tree/model')) {
    return console.log(modern ? 'Arduino VENTUNO Q\nbench-b\n0.9.0' : 'Arduino UnoQ\nbench-a\n0.5.0');
  }
  if (remote.includes('/sys/class/video4linux')) return;
  if (remote.endsWith('app restart --help')) return console.log(modern ? '--force' : 'restart');
  if (remote.includes('python3 -c ')) {
    const launch = "'arduino-app-cli' 'app' 'restart' '" + app + "'" + (modern ? " '--force'" : '');
    if (!remote.endsWith(launch)) throw new Error('Wrong restart arguments for ' + serial);
    let body = '';
    for await (const chunk of process.stdin) body += chunk;
    if (!body.includes('python/main.py') || !body.endsWith('end\n')) throw new Error('Incomplete upload');
    return console.log('qboard:launch\nStarted');
  }
  if (remote.endsWith('app logs --help')) return console.log(modern ? '--all' : 'logs');
  if (remote.endsWith('app logs ' + app + ' --tail 100' + (modern ? ' --all --follow' : ''))) {
    console.log('[Python] Hello ' + serial);
    return console.log('QBOARD_METRICS ' + JSON.stringify({
      model: 'classifier', input: 'frames', samples: 100, warmup: 5,
      medianMs: modern ? 31 : 84, p95Ms: modern ? 39 : 101,
    }));
  }
  if (remote.endsWith('app stop ' + app)) return console.log('Stopped ' + serial);
  throw new Error('Unexpected board command: ' + remote);
}

test('CLI runs on both board types, reports failures and compares recorded metrics', {
  skip: process.platform === 'win32', // Temporary executable uses a POSIX shebang.
}, t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qboard-cli-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const adb = path.join(tmp, 'fake adb');
  fs.writeFileSync(adb, '#!/usr/bin/env node\n(' + fakeAdb.toString() + ')();\n', { mode: 0o755 });
  const cwd = path.join(tmp, 'Demo');
  fs.mkdirSync(path.join(cwd, 'python'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'app.yaml'), 'name: Demo\n');
  fs.writeFileSync(path.join(cwd, 'python/main.py'), 'print("Hello")\n');
  const env = { PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
    QBOARD_HOME: path.join(tmp, 'history'), QBOARD_ADB: adb };
  function cli(...args) {
    const bin = path.resolve(__dirname, '../bin/qboard.js');
    const { stdout, stderr, status } = spawnSync(process.execPath, [bin, ...args, '--json'], {
      env, cwd, encoding: 'utf8', timeout: 15000,
    });
    assert.ok(stdout, stderr || 'CLI did not produce JSON');
    const events = stdout.trim().split('\n').map(line => JSON.parse(line));
    const last = events.pop();
    assert.equal(status, last.ok ? 0 : 1, stdout);
    if (args.includes('--follow')) assert.ok(events.some(e => e.type === 'line' && e.line.source === 'Python'));
    else assert.equal(events.length, 0);
    if (args.includes('--camera')) {
      assert.equal(last.ok, false);
      return last.error;
    }
    assert.equal(last.ok, true, stdout);
    return last.result;
  }

  const boards = cli('boards');
  assert.deepEqual(boards.map(b => b.model), ['UNO Q', 'VENTUNO Q']);
  const error = cli('check', '--board', 'usb:A', '--camera');
  assert.equal(error.code, 'NO_CAMERA');
  assert.equal(cli('show', error.runId).status, 'Check failed');
  const a = cli('run', '--board', 'usb:A');
  const b = cli('run', '--board', 'usb:B', '--follow');
  for (const run of [a, b]) {
    assert.equal(run.status, 'Launched');
    assert.ok(run.lines.some(line => line.source === 'Launch' && line.message === 'Started'));
    assert.ok(run.lines.some(line => line.message === 'Hello ' + run.board.id.slice(4)));
  }
  assert.deepEqual(cli('show', b.id), b);
  assert.equal(cli('history').length, 3);
  const diff = cli('compare', a.id, b.id);
  assert.equal(diff.changes.medianMs, -53);
  assert.equal(diff.changes.p95Ms, -62);
  assert.equal(cli('logs', '--board', 'usb:A').metrics.medianMs, 84);
  assert.equal(cli('stop', '--board', 'usb:A').message, 'Stopped A');
});
