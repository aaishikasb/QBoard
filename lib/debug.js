'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');

// Runs only in the separate debug deployment. Restore the exact user source
// before loading it so breakpoints, tracebacks and line numbers agree.
const bootstrap = [
  'import os, runpy, debugpy',
  'os.replace(os.path.join(os.path.dirname(__file__), "qboard_entry.py"), __file__)',
  'debugpy.listen(("127.0.0.1", 5678))',
  'print("QBOARD_DEBUG_READY", flush=True)',
  'debugpy.wait_for_client()',
  'runpy.run_path(__file__, run_name="__main__")',
].join('\n');

async function debugFiles(root) {
  const folder = path.join(root, 'python');
  if ((await fs.readdir(folder)).includes('qboard_entry.py')) {
    throw new Error('Rename python/qboard_entry.py before debugging. The debugger uses that filename.');
  }
  let requirements = '';
  try {
    requirements = await fs.readFile(path.join(folder,'requirements.txt'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return {
    'python/main.py': bootstrap,
    'python/qboard_entry.py': await fs.readFile(path.join(folder, 'main.py')),
    'python/requirements.txt': requirements + '\ndebugpy>=1.8,<2\n',
  };
}

// The debugger listens only inside the app container. Relay one DAP session
// through the same authenticated board transport, without publishing a port.
const relay = [
  'import os, socket, sys, threading, shutil',
  's = socket.create_connection(("127.0.0.1", 5678))',
  'def upload():',
  '    try:',
  '        while True:',
  '            chunk = os.read(0, 65536)',
  '            if not chunk: break',
  '            s.sendall(chunk)',
  '    finally:',
  '        s.shutdown(socket.SHUT_WR)',
  'threading.Thread(target=upload, daemon=True).start()',
  'shutil.copyfileobj(s.makefile("rb", buffering=0), sys.stdout.buffer)',
].join('\n');

async function attach(connection, app, signal, emit) {
  const query = 'docker ps -q --filter label=cc.arduino.app.main=true --filter label=cc.arduino.app.path=' + app.remote;
  const id = (await connection.exec(query, { signal, timeout: 12000 })).stdout.trim();
  if (!/^[a-f0-9]{12,64}$/.test(id)) {
    throw new Error('Could not identify one running Python container. Check Docker access and the board software.');
  }
  const server = net.createServer();
  const ready = once(server, 'listening', { signal });
  server.listen(0, '127.0.0.1');
  let child, client;
  try {
    await ready;
    const event = {
      type: 'debug', host: '127.0.0.1', port: server.address().port,
      localRoot: app.root, remoteRoot: '/app',
    };
    const incoming = once(server, 'connection', { signal });
    emit(event);
    [client] = await incoming;
    server.close();
    child = connection.spawn("docker exec -i " + id + " python3 -u -c '" + relay + "'", { signal });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on('error', () => client.destroy());
    client.on('error', () => child.kill());
    client.on('close', () => child.kill());
    client.pipe(child.stdin);
    child.stdout.pipe(client);
    const [code] = await once(child, 'close');
    signal?.throwIfAborted();
    if (code) throw new Error(stderr || 'The Python debug connection closed unexpectedly.');
  } finally {
    client?.destroy();
    child?.kill();
    if (server.listening) server.close();
  }
}

module.exports = { debugFiles, attach };
