'use strict';

const childProcess = require('node:child_process');
const { createInterface } = require('node:readline');
const { pipeline, Readable } = require('node:stream');

const probe = [
  "tr -d '\\000' < /proc/device-tree/model",
  "printf ' '",
  "tr '\\000' ' ' < /proc/device-tree/compatible",
  "printf '\\n'",
  'hostname',
  'if command -v arduino-app-cli >/dev/null; then arduino-app-cli version; fi',
].join('; ');

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function run(file, args, { signal, input, onLine, timeout } = {}) {
  signal?.throwIfAborted();
  const child = childProcess.spawn(file, args, { windowsHide: true, signal });
  const output = { stdout: '', stderr: '' };
  let error;
  function stop(reason) {
    error ??= reason;
    child.kill('SIGKILL');
  }

  return new Promise((resolve, reject) => {
    const timer = timeout && setTimeout(() => {
      stop(failure('ETIMEDOUT', 'Board command timed out. Check the connection and retry.'));
    }, timeout);
    child.once('error', reason => {
      if (reason.code !== 'ENOENT') {
        stop(reason);
      } else if (file === 'ssh') {
        error = failure('NO_SSH', 'Install OpenSSH and add ssh to PATH.');
      } else {
        error = failure('NO_ADB', 'Install Android Platform Tools and add adb to PATH or provide its path.');
      }
    });
    for (const name of ['stdout', 'stderr']) {
      const stream = child[name];
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        output[name] += chunk;
        // Live logs can run indefinitely. Keep only a tail for error reporting.
        if (onLine && output[name].length > 65536) output[name] = output[name].slice(-65536);
      });
      if (onLine) {
        const reader = createInterface({ input: stream, crlfDelay: Infinity });
        reader.on('error', stop);
        reader.on('line', line => {
          try {
            onLine(line, name);
          } catch (reason) {
            stop(reason);
          }
        });
      } else {
        stream.on('error', stop);
      }
    }

    let writeError;
    if (input != null) {
      const source = Buffer.isBuffer(input) ? Readable.from([input]) : input;
      pipeline(source, child.stdin, reason => {
        if (!reason) return;
        // Preserve the remote diagnostic when the receiver rejects an upload early.
        if (['EPIPE', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(reason.code)) writeError = reason;
        else stop(reason);
      });
    } else {
      child.stdin.end();
    }
    child.once('close', (code, killedBy) => {
      clearTimeout(timer);
      if (error) return reject(error);
      if (code !== 0) {
        const detail = output.stderr.trim() || output.stdout.trim() || 'Board command exited with ' + (killedBy || code);
        return reject(Object.assign(failure('REMOTE_ERROR', detail), { exitCode: code }));
      }
      if (writeError) return reject(writeError);
      resolve(output);
    });
  });
}

async function connect(id, { adb = 'adb', signal } = {}) {
  const usb = /^usb:[a-z0-9_][a-z0-9_.-]*$/i.test(id);
  if (!usb && !/^ssh:[a-z0-9_][a-z0-9_.-]*@[a-z0-9][a-z0-9_.-]*$/i.test(id)) {
    throw failure('INVALID_TARGET', 'Choose a board using usb:SERIAL or ssh:user@host.');
  }
  const target = id.slice(4);
  const file = usb ? adb : 'ssh';
  const prefix = usb
    ? ['-s', target, 'shell', '-T']
    : ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', target];
  // ADB may set TMPDIR to Android's /data/local/tmp on Linux boards.
  const args = command => [...prefix, 'export TMPDIR=/tmp; ' + command];
  const exec = (command, options) => run(file, args(command), { signal, ...options });
  const spawn = (command, options = {}) => childProcess.spawn(file, args(command), {
    windowsHide: true, signal: options.signal ?? signal,
  });

  const { stdout } = await exec(probe, { timeout: 12000 });
  const [hardware, host, ...versionLines] = stdout.replaceAll('\0', '').split(/\r?\n/);
  // Linux device-tree compatibles also cover early images with board codenames.
  let model;
  if (/\bventuno[ _-]*q\b|arduino,monza\b/i.test(hardware)) model = 'VENTUNO Q';
  else if (/\buno[ _-]*q\b|arduino,imola\b/i.test(hardware)) model = 'UNO Q';
  if (!model || !host) {
    throw failure('UNSUPPORTED_BOARD', id + ' did not identify as an Arduino UNO Q or VENTUNO Q.');
  }
  const version = versionLines.join(' ').match(/\bv?\d+\.\d+\.\d+[\w.+-]*/)?.[0];
  if (!version) {
    throw failure('MISSING_CLI', 'Check that arduino-app-cli version works on ' + host + ' and update the board software.');
  }
  return { board: { id, model, host, version }, exec, spawn };
}

async function discover({ adb = 'adb', signal } = {}) {
  const { stdout } = await run(adb, ['devices', '-l'], { signal, timeout: 10000 });
  const serials = [...stdout.matchAll(/^(\S+)[ \t]+device\b/gm)].map(match => match[1]);
  const devices = await Promise.allSettled(serials.map(serial => connect('usb:' + serial, { adb, signal })));
  signal?.throwIfAborted();
  return devices.filter(result => result.status === 'fulfilled').map(result => result.value.board);
}

module.exports = { connect, discover };
