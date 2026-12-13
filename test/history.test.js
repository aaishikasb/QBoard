'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, parseMetrics } = require('../lib/history');
const { location } = require('../extension/views');

test('only compare app timings from matching benchmarks', () => {
  const metrics = { model:'m1', input:'img', samples:100, warmup:10, medianMs:12, p95Ms:16 };
  const before = { hash:'one', board:{ version:'0.14' }, metrics, launchMs:702 };
  const after = { ...before, hash:'two', metrics:{ ...metrics, medianMs:10 }, launchMs:620 };
  assert.deepEqual(compare(before,after).changes, { launchMs:-82, medianMs:-2, p95Ms:0 });
  after.metrics.input = 'other';
  const comparison = compare(before,after);
  assert.deepEqual(comparison.changes, { launchMs:-82 });
  assert.match(comparison.notes.join(' '),/App files differ/);
  assert.equal(parseMetrics('QBOARD_METRICS invalid'), undefined);
  assert.equal(parseMetrics('QBOARD_METRICS ' + JSON.stringify({ ...metrics,p95Ms:1 })), undefined);
});

test('board output links only to local Python and sketch source', () => {
  assert.deepEqual(location(' File "/app/python/main.py", line 9, in classify'), {file:'python/main.py',line:9});
  assert.deepEqual(location('/build/sketch/sketch.ino:30:1: error'), {file:'sketch/sketch.ino',line:30});
  assert.equal(location('/app/python/../../unsafe.py:1'), undefined);
  assert.equal(location('/tmp/example.py:1'), undefined);
});
