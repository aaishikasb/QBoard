'use strict';

const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { stripVTControlCharacters } = require('node:util');
const { connect, discover } = require('./transport');
const { appTarget, inspectApp, deploy } = require('./deploy');
const { debugFiles, attach } = require('./debug');
const store = require('./history');

const commands = ['boards', 'check', 'deploy', 'run', 'debug', 'stop', 'logs', 'history', 'show', 'compare'];

async function checkCamera(connection) {
  const { stdout } = await connection.exec(
    'for v in /sys/class/video4linux/video*; do ' +
    'case "$(readlink -f "$v")" in */usb[0-9]*/*) echo "/dev/\${v##*/}";; esac; done',
    { timeout: 10000 }
  );
  if (!stdout.trim()) {
    throw Object.assign(new Error('No USB video device detected on ' + connection.board.host +
      '. Connect the camera to the board and check again.'), { code: 'NO_CAMERA' });
  }
  return stdout.trim().split(/\s+/);
}

async function launchArgs(connection, remote) {
  // Older CLIs always restart. Newer ones can reuse a bind mount pointing
  // at the previous directory unless a full restart is requested.
  const help = await connection.exec('arduino-app-cli app restart --help', { timeout: 12000 });
  const args = ['arduino-app-cli', 'app', 'restart', remote];
  if (help.stdout.includes('--force')) args.push('--force');
  return args;
}

async function logs(connection, app, { follow, signal, sketch, debug }, log, emit) {
  const help = await connection.exec('arduino-app-cli app logs --help', { timeout: 12000, signal });
  let command = 'arduino-app-cli app logs ' + app.remote + ' --tail 100';
  if (help.stdout.includes('--all')) command += ' --all';
  if (follow) command += ' --follow';
  const controller = new AbortController();
  const streamSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  let monitor, timer, session, sessionError;
  if (sketch && follow) {
    // monitor exits on stdin EOF, even when only reading sketch output.
    monitor = connection.exec('arduino-app-cli monitor', {
      input: new PassThrough(), signal: streamSignal, onLine: line => log('Sketch', line),
    }).catch(error => {
      if (!streamSignal.aborted) log('Sketch', 'Monitor unavailable. ' + error.message);
    });
  }
  if (debug) {
    timer = setTimeout(() => {
      sessionError = new Error('Python did not reach debugpy. Check the Python logs and package installation.');
      controller.abort();
    }, 90000);
  }
  try {
    await connection.exec(command, {
      signal: streamSignal, timeout: follow ? undefined : 20000,
      onLine(line, stream) {
        const prefix = line.match(/^\[([^\]]+)\]\s*/);
        const source = prefix?.[1].includes(' (') ? 'Brick' : 'Python';
        const message = prefix && source === 'Python' ? line.slice(prefix[0].length) : line;
        log(stream === 'stderr' ? 'Logs' : source, message);
        if (debug && !session && message.trim() === 'QBOARD_DEBUG_READY') {
          clearTimeout(timer);
          session = attach(connection, app, streamSignal, emit)
            .catch(error => { sessionError = error; })
            .finally(() => controller.abort());
        }
      },
    });
    if (debug && !session) throw new Error('Python exited before the debugger attached. Check the board logs.');
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
    await Promise.all([monitor, session]);
  }
  if (sessionError) throw sessionError;
}

async function execute(command, options = {}, emit = () => {}) {
  if (!commands.includes(command)) throw new Error('Unknown command. Run qboard --help.');
  const { board, signal, ids = [], camera = false } = options;
  const cwd = path.resolve(options.cwd || process.cwd());
  const transport = { signal, adb: options.adb || process.env.QBOARD_ADB || 'adb' };
  if (command === 'boards') {
    if (board) return [(await connect(board, transport)).board];
    return discover(transport);
  }
  if (command === 'history') return store.history(cwd);
  if (command === 'show') return store.read(cwd, ids[0]);
  if (command === 'compare') {
    if (ids.length !== 2 || ids[0] === ids[1]) throw new Error('Choose two different run IDs from qboard history.');
    return store.compare(store.read(cwd, ids[0]), store.read(cwd, ids[1]));
  }
  if (!board) throw new Error('Select a board with --board usb:SERIAL or --board ssh:user@host. Run qboard boards to list USB boards.');
  // Logs and stop must still work when the developer is mid-edit.
  const app = await (['logs', 'stop'].includes(command) ? appTarget(cwd) : inspectApp(cwd));
  const connection = await connect(board, transport);
  const debug = command === 'debug';
  if (debug || options.debugApp) app.remote += '-qboard-debug';
  if (command === 'stop') {
    const response = await connection.exec('arduino-app-cli app stop ' + app.remote, { timeout: 60000 });
    return { board: connection.board, app: app.name, status: 'Stopped', message: response.stdout.trim() };
  }
  const run = {
    id: Date.now() + '-' + randomBytes(4).toString('hex'),
    startedAt: new Date().toISOString(), command, board: connection.board,
    app: app.name, hash: command === 'logs' ? null : app.hash, remote: app.remote,
    status: 'Checking', lines: [],
  };
  let lastSave = 0;
  function log(source, raw) {
    const message = stripVTControlCharacters(raw).slice(0, 4096);
    const line = { time: new Date().toISOString(), source, message };
    if (run.lines.length === 500) run.lines.shift();
    run.lines.push(line);
    const metrics = source === 'Python' && store.parseMetrics(message);
    if (metrics) run.metrics = metrics;
    // Make live runs available to a second CLI process while VS Code streams them.
    if (phase === 'Logs' && (metrics || Date.now() - lastSave >= 1000)) {
      store.save(cwd, run);
      lastSave = Date.now();
    }
    emit({ type: 'line', line });
  }
  function status(value) {
    run.status = value;
    emit({ type: 'status', run: store.summary(run) });
  }

  let debugStarted = false;
  let phase = 'Check';
  try {
    status('Checking');
    log('Check', 'Connected to ' + run.board.host + ' · ' + run.board.model + ' · App CLI ' + run.board.version);
    if (command !== 'logs') {
      log('Check', 'App files verified · ' + app.hash);
      if (camera) {
        run.cameras = await checkCamera(connection);
        log('Check', 'USB video devices: ' + run.cameras.join(', '));
      }
    }
    if (command === 'check') {
      status('Checks passed');
    } else if (command !== 'logs') {
      const launch = command === 'deploy' ? [] : await launchArgs(connection, app.remote);
      if (debug) await connection.exec('docker ps -q >/dev/null', { timeout: 10000 });
      phase = 'Deploy';
      status('Deploying');
      log(phase, 'Syncing ' + app.name + ' to ' + app.remote);
      const start = performance.now();
      let startLaunch;
      await deploy(connection, app, {
        signal, launch, debug: debug ? await debugFiles(app.root) : undefined,
        onLine: line => log(phase, line),
        onLaunch() {
          startLaunch = performance.now();
          run.deployMs = Math.round(startLaunch - start);
          phase = 'Launch';
          status('Launching');
        },
      });
      if (!launch.length) {
        run.deployMs = Math.round(performance.now() - start);
        status('Deployed');
      } else {
        run.launchMs = Math.round(performance.now() - startLaunch);
        debugStarted = debug;
        status(debug ? 'Debugging' : 'Launched');
      }
    }
    if (['logs','run','debug'].includes(command)) {
      phase = 'Logs';
      if (command === 'logs') status('Logs');
      store.save(cwd, run);
      const sketch = fs.existsSync(path.join(app.root, 'sketch', 'sketch.ino'));
      await logs(connection, app, { signal, debug, follow: options.follow || debug, sketch }, log, emit);
      if (debug) status('Debug ended');
    }
    return run;
  } catch (error) {
    if (signal?.aborted) {
      status(phase === 'Logs' && !debug ? run.status : 'Cancelled');
      throw signal.reason;
    }
    run.error = { code: error.code || 'BOARD_ERROR', message: error.message, phase };
    log(phase, error.message);
    status(phase + ' failed');
    error.runId = run.id;
    throw error;
  } finally {
    if (debugStarted) {
      try {
        await connection.exec('arduino-app-cli app stop ' + app.remote, { signal: undefined, timeout: 20000 });
      } catch (error) {
        log('Debug', 'Could not stop the debug copy. Run qboard stop --debug-app. ' + error.message);
      }
    }
    store.save(cwd, run);
  }
}

module.exports = { execute, commands };
