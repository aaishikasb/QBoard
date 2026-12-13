'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const { deploy, inspectApp } = require('../lib/deploy');

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'qboard-test-'));
  t.after(() => fs.rm(tmp, { force: true, recursive: true }));
  const root = path.join(tmp, "Cal's board", 'app');
  const apps = path.join(tmp, 'ArduinoApps');
  await fs.mkdir(path.join(root, 'python'), { recursive: true });
  await fs.writeFile(path.join(root, 'app.yaml'), 'name: Camera example\n');
  await fs.writeFile(path.join(root, 'python/main.py'), 'print("first")\n');
  return { root, apps };
}

// Exercise the exact receiver on a fake board, including its shell quoting.
function localBoard(apps, truncate = false) {
  return {
    async exec(command, { input, onLine }) {
      const chunks = [];
      for await (const chunk of input) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const script = command.replaceAll('/home/arduino/ArduinoApps', apps)
        .replace('if os.geteuid() == 0:', 'if False:');
      const child = spawn('/bin/sh', ['-c', script]);
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.stdin.end(truncate ? body.subarray(0, -5) : body);
      const code = await new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      });
      for (const line of stdout.trim().split('\n')) if (line) onLine(line, 'stdout');
      if (code) throw new Error(stderr || 'Launch failed');
    },
  };
}

test('resolves nested apps, validates both sketch files and rejects symlinks', async t => {
  const { root } = await fixture(t);
  const app = await inspectApp(path.dirname(root));
  assert.equal(app.slug, 'Cal-s-board');
  assert.equal(app.remote, '/home/arduino/ArduinoApps/Cal-s-board');
  await fs.writeFile(path.join(root, '.env.local'), 'private');
  await fs.mkdir(path.join(root, 'data'));
  await fs.writeFile(path.join(root, 'data/board.db'), 'private');
  assert.deepEqual(await inspectApp(root), app);
  await fs.mkdir(path.join(root, 'sketch'));
  await fs.writeFile(path.join(root, 'sketch/sketch.yaml'), '');
  await assert.rejects(inspectApp(root), /sketch\.ino/);
  await fs.writeFile(path.join(root, 'sketch/sketch.ino'), '');
  await fs.unlink(path.join(root, 'sketch/sketch.yaml'));
  await assert.rejects(inspectApp(root), /sketch\.yaml/);
  await fs.writeFile(path.join(root, 'sketch/sketch.yaml'), '');
  assert.notEqual((await inspectApp(root)).hash, app.hash);
  if (process.platform !== 'win32') {
    await fs.symlink('../.env.local', path.join(root, 'python/link'));
    await assert.rejects(inspectApp(root), /symbolic link/);
  }
});

const requiresPosix = { skip: process.platform === 'win32' };
test('uploads binary files, preserves state, and never activates a partial or changed upload', requiresPosix, async t => {
  const { root, apps } = await fixture(t);
  const binary = Buffer.alloc(302000, 0x84);
  await fs.writeFile(path.join(root, 'my model.bin'), binary);
  const app = await inspectApp(root);
  const live = path.join(apps, app.slug);
  const board = localBoard(apps);
  await deploy(board, app);
  assert.deepEqual(await fs.readFile(path.join(live, 'my model.bin')), binary);
  for (const folder of ['data', '.cache']) {
    await fs.mkdir(path.join(live, folder));
    await fs.writeFile(path.join(live, folder, 'sentinel'), 'keep');
  }
  await fs.unlink(path.join(root, 'my model.bin'));
  await assert.rejects(deploy(board, app), /changed during upload/);
  const updated = await inspectApp(root);
  await assert.rejects(deploy(localBoard(apps, true), updated), /interrupted/);
  assert.deepEqual(await fs.readFile(path.join(live, 'my model.bin')), binary);
  await deploy(board, updated);
  await assert.rejects(fs.stat(path.join(live, 'my model.bin')), { code: 'ENOENT' });
  for (const folder of ['data', '.cache']) {
    assert.equal(await fs.readFile(path.join(live, folder, 'sentinel'), 'utf8'), 'keep');
  }
});

test('refuses unmanaged folders and distinguishes launch errors from sync errors', requiresPosix, async t => {
  const { root, apps } = await fixture(t);
  const app = await inspectApp(root);
  const board = localBoard(apps);
  await fs.mkdir(path.join(apps, app.slug), { recursive: true });
  await assert.rejects(deploy(board, app), { phase: 'deploy', message: /belongs to another app/ });
  app.remote += '-debug';
  const events = [];
  await assert.rejects(deploy(board, app, {
    debug: { 'python/qboard_entry.py': Buffer.from('print(42)'), 'python/main.py': 'import debugpy' },
    launch: ['sh', '-c', 'echo launching; exit 1'],
    onLaunch: () => events.push('start'),
    onLine: line => events.push(line),
  }), { phase: 'launch' });
  assert.deepEqual(events, ['start', 'launching']);
  const debugFile = path.join(apps, app.slug + '-debug/python/qboard_entry.py');
  assert.equal(await fs.readFile(debugFile, 'utf8'), 'print(42)');
  assert.equal(await fs.readFile(path.join(path.dirname(debugFile), 'main.py'), 'utf8'), 'import debugpy');
  assert.equal(await fs.readFile(path.join(root, 'python/main.py'), 'utf8'), 'print("first")\n');
  await assert.rejects(fs.stat(path.join(root, 'python/qboard_entry.py')), { code: 'ENOENT' });
});
