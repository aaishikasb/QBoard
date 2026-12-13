'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

function directory(root) {
  const key = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 24);
  return path.join(process.env.QBOARD_HOME || path.join(os.homedir(), '.qboard'), 'runs', key);
}

function files(root) {
  const dir = directory(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => /^\d+-[a-f0-9]+\.json$/.test(name)).sort().reverse();
}

function read(root, id) {
  if (!/^\d+-[a-f0-9]+$/.test(id)) throw new Error('Select a run ID from qboard history.');
  try {
    return JSON.parse(fs.readFileSync(path.join(directory(root), id + '.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Run not found. Select a saved run from qboard history.');
    throw error;
  }
}

function summary({ lines, ...run }) {
  return run;
}

function history(root) {
  return files(root).slice(0, 20).map(name => summary(read(root, name.slice(0, -5))));
}

function save(root, run) {
  const dir = directory(root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dest = path.join(dir, run.id + '.json');
  const temp = dest + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify(run), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, dest);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  for (const old of files(root).slice(20)) fs.rmSync(path.join(dir, old), { force: true });
}

// Applications opt in by printing one summary after timing their own workload.
function parseMetrics(message) {
  const match = message.match(/(?:^|\s)QBOARD_METRICS\s+(\{.*\})\s*$/);
  if (!match) return;
  try {
    const { model, input, samples, warmup, medianMs, p95Ms, backend } = JSON.parse(match[1]);
    if (![model, input].every(key => typeof key === 'string' && key.trim())) return;
    if (!Number.isSafeInteger(samples) || samples < 1 || !Number.isSafeInteger(warmup) || warmup < 0) return;
    if (![medianMs, p95Ms].every(Number.isFinite) || medianMs < 0 || p95Ms < medianMs) return;
    return { model, input, samples, warmup, medianMs, p95Ms, backend: typeof backend === 'string' ? backend : null };
  } catch {
    // A malformed log message must never interrupt a run.
  }
}

function compare(before, after) {
  const result = { before: summary(before), after: summary(after), changes: {}, notes: [] };
  if (before.hash !== after.hash) result.notes.push('App files differ.');
  if (before.board.version !== after.board.version) result.notes.push('App CLI versions differ.');
  if (Number.isFinite(before.launchMs) && Number.isFinite(after.launchMs)) {
    result.changes.launchMs = after.launchMs - before.launchMs;
  }
  if (!before.metrics || !after.metrics) {
    result.notes.push('Both apps must report QBOARD_METRICS to compare inference times.');
  } else if (['model','input','samples','warmup'].some(key => before.metrics[key] !== after.metrics[key])) {
    result.notes.push('Use the same model, input, sample count and warm-up count to compare inference times.');
  } else {
    for (const key of ['medianMs', 'p95Ms']) {
      result.changes[key] = Number((after.metrics[key] - before.metrics[key]).toFixed(6));
    }
  }
  return result;
}

function context(run, lines = run.lines) {
  const { board } = run;
  return [
    run.app + ' · ' + run.command + ' · ' + run.status + ' · ' + run.startedAt,
    board.model + ' · ' + board.host + ' · App CLI ' + board.version,
    run.hash ? 'Source ' + run.hash + ' · ' + run.remote : run.remote,
    ...lines.map(line => [line.time, line.source, line.message].join('  ')),
  ].join('\n');
}

module.exports = { read, history, save, summary, parseMetrics, compare, context };
