'use strict';

const { constants } = require('node:fs');
const { lstat, open, readdir } = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');

const apps = '/home/arduino/ArduinoApps';
const skip = new Set(['.git', '.vscode', '.idea', '.cache', '.venv', 'venv', 'node_modules',
  '__pycache__', '.DS_Store', '.qboard-source', '.ssh', '.aws', '.npmrc', 'id_rsa', 'id_ed25519']);

function validatePath(name) {
  if (/[\\\x00-\x1f]/.test(name) || name.split('/').some(s => !s || s === '.' || s === '..')) {
    throw new Error('Invalid app file path: ' + name);
  }
}

async function collect(root, prefix = '', files = []) {
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    if (skip.has(entry.name) || /^\.env($|\.)|\.(pem|key|p12|pfx|pyc)$/i.test(entry.name)) continue;
    const name = prefix + entry.name;
    if (name === 'data') continue; // The board owns the app's persistent data.
    validatePath(name);
    if (entry.isDirectory()) await collect(root, name + '/', files);
    else if (entry.isFile()) files.push(name);
    else throw new Error('Remove the symbolic link or special file before deploying: ' + name);
  }
  return files;
}

async function statIfPresent(filename) {
  try {
    return await lstat(filename);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// One JSON header followed by exactly size bytes per file. Stream large models
// without buffering the app or requiring tar on the developer's computer.
async function* pack(root, files, overrides = {}) {
  for (const name of files.sort()) {
    validatePath(name);
    if (Object.hasOwn(overrides, name)) {
      const content = Buffer.from(overrides[name]);
      yield Buffer.from(JSON.stringify([name, content.length, false]) + '\n');
      yield content;
      continue;
    }
    const file = await open(path.join(root, name), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const { size, mode } = await file.stat();
      yield Buffer.from(JSON.stringify([name, size, Boolean(mode & 0o111)]) + '\n');
      yield* file.createReadStream({ autoClose: false });
    } finally {
      await file.close();
    }
  }
}

async function appTarget(cwd) {
  let root = path.resolve(cwd);
  if (!await statIfPresent(path.join(root, 'app.yaml'))) root = path.join(root, 'app');
  if (!(await statIfPresent(path.join(root, 'app.yaml')))?.isFile()) {
    throw new Error('Open a folder containing app.yaml or app/app.yaml.');
  }
  if ((await lstat(root)).isSymbolicLink()) throw new Error('Open the app folder directly instead of a symbolic link.');
  const name = path.basename(path.basename(root) === 'app' ? path.dirname(root) : root);
  const slug = name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '');
  if (!slug) throw new Error('Include letters or digits in the app folder name.');
  return { root, name, slug, remote: apps + '/' + slug };
}

async function inspectApp(cwd) {
  const target = await appTarget(cwd);
  const { root } = target;
  const files = await collect(root);
  if (!files.includes('python/main.py')) throw new Error('Add python/main.py to the app.');
  if (await statIfPresent(path.join(root, 'sketch'))) {
    for (const name of ['sketch/sketch.ino', 'sketch/sketch.yaml']) {
      if (!files.includes(name)) throw new Error('Add ' + name + ' or remove the unused sketch folder.');
    }
  }
  const digest = createHash('sha256');
  for await (const chunk of pack(root, files)) digest.update(chunk);
  const hash = digest.digest('hex').slice(0, 12);
  return { ...target, hash };
}

// The board runs Linux. A directory lock covers upload through launch, and a
// previous tree stays recoverable if the connection drops during replacement.
const receive = String.raw`
import fcntl, hashlib, json, os, pwd, shutil, subprocess, sys, tempfile
from pathlib import Path

dest = Path(sys.argv[1])
owner, expected, *launch = sys.argv[2:]
if os.geteuid() == 0:
    user = pwd.getpwnam("arduino")
    os.initgroups(user.pw_name, user.pw_gid)
    os.setgid(user.pw_gid)
    os.setuid(user.pw_uid)
    os.environ.update(HOME=user.pw_dir, USER=user.pw_name, LOGNAME=user.pw_name,
                      XDG_RUNTIME_DIR=f"/run/user/{user.pw_uid}")
    os.chdir(user.pw_dir)
dest.parent.mkdir(exist_ok=True)
lock = os.open(dest.parent, os.O_RDONLY)
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit("Another deployment is in progress. Wait for it to finish, then retry.")

marker = ".qboard-source"
previous = dest.parent.parent / (".qboard-backup-" + dest.name)

def check(folder):
    stamp = folder / marker
    if folder.is_symlink() or stamp.is_symlink() or not stamp.is_file() or stamp.read_text() != owner:
        sys.exit(f"{folder} belongs to another app. Rename the local app folder to deploy separately.")

def restore_data():
    for item in previous.iterdir():
        if item.name in ("data", ".cache", ".env") or item.name.startswith(".env."):
            target = dest / item.name
            if os.path.lexists(target):
                sys.exit(f"Review {item} and {target} before retrying. Both were preserved.")
            item.rename(target)
    shutil.rmtree(previous)

if os.path.lexists(dest):
    check(dest)
if os.path.lexists(previous):
    check(previous)
    if dest.exists():
        restore_data()
    else:
        previous.rename(dest)

stream = sys.stdin.buffer
digest = hashlib.sha256()
with tempfile.TemporaryDirectory(dir=dest.parent.parent, prefix=".qboard-stage-") as directory:
    stage = Path(directory)
    while True:
        header = stream.readline()
        if header == b"end\n":
            break
        if not header:
            sys.exit("Upload interrupted. Retry the deployment.")
        name, size, executable = json.loads(header)
        if Path(name).is_absolute() or ".." in Path(name).parts or size < 0:
            sys.exit("Invalid app file path or size.")
        digest.update(header)
        target = stage / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as out:
            while size:
                chunk = stream.read(min(size, 262144))
                if not chunk:
                    sys.exit("Upload interrupted. Retry the deployment.")
                out.write(chunk)
                digest.update(chunk)
                size -= len(chunk)
        if executable:
            target.chmod(0o755)
    if digest.hexdigest()[:12] != expected:
        sys.exit("App files changed during upload. Save your files and try again.")
    (stage / marker).write_text(owner)
    if dest.exists():
        dest.rename(previous)
    try:
        stage.rename(dest)
    except OSError:
        if previous.exists():
            previous.rename(dest)
        raise
    if previous.exists():
        restore_data()

if launch:
    print("qboard:launch", flush=True)
    sys.exit(subprocess.call(launch, stdin=subprocess.DEVNULL))
`;

function quote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function deploy(connection, app, { signal, onLine, debug, launch = [], onLaunch } = {}) {
  let phase = 'deploy';
  try {
    if (path.posix.dirname(app.remote) !== apps || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(path.posix.basename(app.remote))) {
      throw new Error('Invalid board app directory.');
    }
    const files = await collect(app.root);
    let hash = app.hash;
    if (debug) {
      for (const name of Object.keys(debug)) {
        if (!files.includes(name)) files.push(name);
      }
      const digest = createHash('sha256');
      for await (const chunk of pack(app.root, files, debug)) digest.update(chunk);
      hash = digest.digest('hex').slice(0, 12);
    }
    async function* upload() {
      yield* pack(app.root, files, debug);
      yield Buffer.from('end\n');
    }
    const args = [receive, app.remote, app.name, hash, ...launch];
    await connection.exec('python3 -c ' + args.map(quote).join(' '), {
      signal, input: Readable.from(upload()),
      onLine(line, stream) {
        if (phase === 'deploy' && line === 'qboard:launch') {
          phase = 'launch';
          onLaunch?.();
        } else onLine?.(line, stream);
      },
    });
  } catch (error) {
    error.phase = phase;
    throw error;
  }
}

module.exports = { appTarget, inspectApp, deploy };
