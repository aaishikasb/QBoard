'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { attach, debugFiles } = require('../lib/debug');

const python = ['python3', 'python'].find(name =>
  spawnSync(name, ['-c', 'import sys; sys.exit(sys.version_info < (3, 8))']).status === 0);
const requiresPython = { skip: !python && 'Python is unavailable', timeout: 10000 };

test('debug launcher restores the unchanged entry point before waiting for a client', requiresPython, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qboard-debug-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const folder = path.join(root, 'python');
  const main = path.join(folder, 'main.py');
  const source = 'from __future__ import annotations\nprint(__name__, __file__)\n';
  await fs.mkdir(folder);
  await fs.writeFile(main, source);
  await fs.writeFile(path.join(folder, 'requirements.txt'), 'pillow');
  const files = await debugFiles(root);
  assert.equal(await fs.readFile(main, 'utf8'), source);
  assert.match(files['python/requirements.txt'], /^pillow\ndebugpy/);
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(root, name), content);
  await assert.rejects(debugFiles(root), /qboard_entry\.py/);
  await fs.writeFile(path.join(folder, 'debugpy.py'), [
    'from pathlib import Path',
    'def listen(address):',
    '    assert address == ("127.0.0.1", 5678)',
    '    assert Path(__file__).with_name("main.py").read_text().startswith("from __future__")',
    'def wait_for_client(): print("attached")',
  ].join('\n'));
  const result = spawnSync(python, ['-B', main], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), ['QBOARD_DEBUG_READY', 'attached', '__main__ ' + main]);
  assert.equal(await fs.readFile(main, 'utf8'), source);
});

test('attach relays a small debug frame in both directions before the client closes', requiresPython, async t => {
  const frame = Buffer.from('Content-Length: 2\r\n\r\n{}');
  const adapter = net.createServer(socket => socket.pipe(socket));
  t.after(() => adapter.close());
  adapter.listen(0, '127.0.0.1');
  try {
    await once(adapter, 'listening');
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('Loopback sockets are restricted');
    throw error;
  }
  const app = { root: process.cwd(), remote: '/home/arduino/ArduinoApps/app-qboard-debug' };
  const connection = {
    async exec(command) {
      assert.ok(command.includes('cc.arduino.app.main=true'));
      assert.ok(command.includes('cc.arduino.app.path=' + app.remote));
      return { stdout: '123456abcdef\n' };
    },
    spawn(command, options) {
      // Run the container's Python relay locally, substituting an ephemeral port.
      const [, relay] = command.match(/^docker exec -i 123456abcdef python3 -u -c '([^']+)'$/);
      return spawn(python, ['-u', '-c', relay.replace('5678', adapter.address().port)], options);
    },
  };
  const response = [];
  await attach(connection, app, t.signal, event => {
    assert.equal(event.localRoot, app.root);
    assert.equal(event.remoteRoot, '/app');
    assert.equal(event.host, '127.0.0.1');
    const client = net.connect(event.port, event.host);
    t.after(() => client.destroy());
    client.on('data', bytes => {
      response.push(bytes);
      if (client.bytesRead >= frame.length) client.end();
    });
    client.write(frame);
  });
  assert.deepEqual(Buffer.concat(response), frame);
});
