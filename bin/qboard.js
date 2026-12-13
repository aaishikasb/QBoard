#!/usr/bin/env node
'use strict';

const { parseArgs } = require('node:util');
const { execute } = require('../lib/commands');
const { context } = require('../lib/history');

const help = `qboard <command> [options]

  boards             Discover USB boards, or verify one --board
  check              Check the app structure and board connection
  deploy             Upload the workspace without launching
  run                Deploy and restart the app
  debug              Launch an isolated debug copy and wait for VS Code
  stop               Stop the app on the selected board
  logs               Read the last 100 app log lines
  history            List recent runs for this workspace
  show ID            Print a run and its saved logs
  compare ID ID      Compare two runs in order

  --board TARGET     usb:SERIAL or ssh:user@host (or QBOARD_BOARD)
  --app DIR          Workspace with app.yaml or app/app.yaml (default: .)
  --adb FILE         Path to adb (or QBOARD_ADB)
  --camera           Require a USB video device before deploying
  --follow           Stream app and available sketch logs with run or logs
  --debug-app        Target the separate debug copy with stop or logs
  --json             JSON result, or NDJSON events for --follow and debug
  --help             Show this help`;

function printResult(command, result) {
  if (command === 'boards') {
    for (const b of result) console.log([b.id, b.model, b.host, b.version].join('\t'));
    if (!result.length) console.log('No USB boards found. Connect a powered board with a data cable or specify --board ssh:user@host.');
  } else if (command === 'history') {
    for (const run of result) console.log([run.id, run.startedAt, run.board.host, run.command, run.status].join('\t'));
    if (!result.length) console.log('No saved runs. Start with qboard check --board TARGET.');
  } else if (command === 'show') console.log(context(result));
  else if (command === 'compare') {
    const { before, after, changes, notes } = result;
    console.table([before, after].map(run => ({
      board: run.board.model, host: run.board.host, hash: run.hash, launchMs: run.launchMs,
      medianMs: run.metrics?.medianMs, p95Ms: run.metrics?.p95Ms,
    })));
    for (const [key, value] of Object.entries(changes)) console.log(key + ' change: ' + value);
    for (const note of notes) console.log(note);
  } else console.log(result.status + ' · ' + result.board.host + (result.id ? ' · ' + result.id : ''));
}

const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      board: { type: 'string' }, app: { type: 'string' }, adb: { type: 'string' },
      json: { type: 'boolean' }, follow: { type: 'boolean' }, camera: { type: 'boolean' },
      'debug-app': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, ...ids] = positionals;
  if (values.help || !command) return console.log(help);
  const count = command === 'show' ? 1 : command === 'compare' ? 2 : 0;
  if (ids.length !== count) throw new Error('Check the number of run IDs. Run qboard --help.');
  if (values.follow && !['run','logs'].includes(command)) throw new Error('Use --follow with run or logs.');
  if (values['debug-app'] && !['stop','logs'].includes(command)) throw new Error('Use --debug-app with stop or logs.');
  const stream = values.follow || command === 'debug';
  function emit(event) {
    if (values.json) {
      if (stream) console.log(JSON.stringify(event));
    } else if (event.type === 'line') console.log('[' + event.line.source + '] ' + event.line.message);
    else if (event.type === 'debug') console.log('Attach debugpy to 127.0.0.1:' + event.port + ' with ' + event.localRoot + ' mapped to /app.');
  }
  const result = await execute(command, {
    ids, cwd: values.app, adb: values.adb, board: values.board || (command === 'boards' ? undefined : process.env.QBOARD_BOARD),
    camera: values.camera, follow: values.follow, debugApp: values['debug-app'], signal: controller.signal,
  }, emit);
  if (values.json) console.log(JSON.stringify({ ok: true, result }));
  else printResult(command, result);
}

main().catch(error => {
  const cancelled = controller.signal.aborted;
  const code = cancelled ? 'CANCELLED' : error.code || 'QBOARD_ERROR';
  const message = cancelled ? 'Operation cancelled.' : error.message;
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: { code, message, runId: error.runId } }));
  else console.error(message);
  process.exitCode = cancelled ? 130 : 1;
});
