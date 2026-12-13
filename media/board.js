'use strict';

const vscode = acquireVsCodeApi();
const main = document.querySelector('main');
const sidebar = document.body.classList.contains('controls');
const get = id => document.getElementById(id);
const send = (action, args = {}) => vscode.postMessage({ action, ...args });
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
let state, filtered = [], displayedId;

const paths = {
  folder: 'M2 5.5h7l2 2h11v12H2z',
  board: 'M3 3h18v18H3z M8 3v5h3m5 13v-5h-3M3 15h4v-3m14-3h-4v3',
  down: 'm6 9 6 6 6-6',
  play: 'M7 4.5 19 12 7 19.5Z',
  stop: 'M5 5h14v14H5z',
  debug: 'M6 9h12v6a6 6 0 0 1-12 0zM9 9V7a3 3 0 0 1 6 0v2M8 3l2 2m6-2-2 2M2 8l4 3m16-3-4 3M2 14h4m12 0h4M3 21l4-3m14 3-4-3M12 14v7',
  check: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0ZM8 12l3 3 5-6',
  logs: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  compare: 'M3 7h18l-4-4M21 17H3l4 4',
  error: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0ZM9 9l6 6m0-6-6 6',
  copy: 'M8 8h12v13H8zM4 16V3h11',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(label, action, className) {
  const item = node('button', label, className);
  item.onclick = action;
  return item;
}

function time(value) {
  return clock.format(new Date(value));
}

function runTitle(run) {
  const at = new Date(run.startedAt);
  return [run.board.model, run.board.host, date.format(at) + ', ' + time(at)].join(' · ');
}

function renderSidebar() {
  const { board, busy, phase, runs, app, hasApp, multipleFolders, outputVisible } = state;
  const locked = busy && !['Launched', 'Logs'].includes(phase);
  get('workspace').hidden = !multipleFolders;
  get('workspace').disabled = !!busy;
  get('workspaceName').textContent = app || 'Choose workspace';
  get('folder').hidden = multipleFolders || !app;
  get('folderName').textContent = app || '';
  get('model').textContent = board?.model || 'Choose board';
  get('host').textContent = board ? board.host + (board.id.startsWith('usb:') ? ' · USB' : ' · SSH') : '';
  get('choose').disabled = !!locked;
  get('missing').hidden = !!hasApp;
  get('actions').hidden = !hasApp;
  const progress = busy === 'stop' ? 'Stopping' : phase || 'Connecting';
  get('runLabel').textContent = locked ? progress + '…' : 'Deploy and run';
  get('run').disabled = get('debug').disabled = get('check').disabled = !!locked;
  get('stop').hidden = !busy && !state.canStop;
  get('stop').disabled = busy === 'stop';
  get('stopLabel').textContent = locked && !['stop', 'debug'].includes(busy) ? 'Cancel' : 'Stop app';
  get('history').setAttribute('aria-pressed', String(outputVisible && state.mode === 'logs'));
  get('compare').setAttribute('aria-pressed', String(outputVisible && state.mode === 'compare'));

  const focused = document.activeElement?.dataset.run;
  const entries = runs.map(run => {
    const item = button('', () => send('select', { id: run.id }), 'entry');
    item.dataset.run = run.id;
    const failed = run.status.endsWith('failed');
    item.setAttribute('aria-current', String(outputVisible && state.mode === 'logs' && run.id === state.selected));
    item.title = runTitle(run);
    const at = new Date(run.startedAt);
    const today = at.toDateString() === new Date().toDateString();
    const when = node('time', today ? time(at) : date.format(at));
    when.dateTime = run.startedAt;
    const detail = node('span', undefined, 'detail');
    detail.append(node('bdi', run.board.host), ' · ', node('span', run.status, failed ? 'failure' : ''));
    const title = node('span', run.board.model, 'entry-title');
    if (failed) title.append(icon('error'));
    item.append(title, when, detail);
    return item;
  });
  get('recent').replaceChildren(...entries);
  if (focused) entries.find(entry => entry.dataset.run === focused)?.focus({ preventScroll: true });
  get('empty').hidden = !!runs.length || !hasApp;
  get('recentTitle').hidden = !runs.length && !hasApp;
  get('error').textContent = state.error;
}

function comparison() {
  const result = state.comparison;
  const panel = get('comparison');
  if (!result) {
    const count = state.runs.filter(run => run.command === 'run' && Number.isFinite(run.launchMs)).length;
    panel.replaceChildren(node('p', count ? 'Run the app once more to compare it with your first run.' :
      'Select Deploy and run twice to compare results. You can switch boards between runs.'));
    return;
  }
  const focused = document.activeElement?.id;
  const { before, after, changes, notes } = result;
  const pickers = node('div', undefined, 'pickers');
  const finished = state.runs.filter(run => run.command === 'run' && Number.isFinite(run.launchMs));
  for (const [id, title, choice] of [['before', 'Baseline', before], ['after', 'Compare with', after]]) {
    const label = node('label', title);
    const select = node('select');
    select.id = id;
    select.title = runTitle(choice);
    for (const run of finished) select.add(new Option(runTitle(run), run.id, false, run.id === choice.id));
    select.onchange = () => {
      let pair = [get('before').value, get('after').value];
      if (pair[0] === pair[1]) pair = [after.id, before.id];
      send('compare', { pair });
    };
    // Native select menus support the keyboard, but clip long board names.
    const field = node('span', undefined, 'picker');
    const text = node('bdi', runTitle(choice));
    text.setAttribute('aria-hidden', 'true');
    field.append(text, icon('down'), select);
    label.append(field);
    pickers.append(label);
  }
  const table = node('table');
  table.setAttribute('aria-label', 'Run comparison');
  const rows = [['Metric', before.board.model, after.board.model, 'Change'],
    ['Launch time', before.launchMs, after.launchMs, changes.launchMs, 'ms']];
  if (before.metrics || after.metrics) {
    for (const [title, key] of [['Median inference','medianMs'], ['95th percentile','p95Ms'],
      ['Model','model'], ['Input','input'], ['Samples','samples'], ['Warm-up','warmup'], ['Backend','backend']]) {
      if (before.metrics?.[key] == null && after.metrics?.[key] == null) continue;
      rows.push([title, before.metrics?.[key], after.metrics?.[key], changes[key], key.endsWith('Ms') ? 'ms' : '']);
    }
  }
  rows.push(['App files', before.hash, after.hash], ['App CLI', before.board.version, after.board.version]);
  for (const [i, row] of rows.entries()) {
    const tr = node('tr');
    const timing = row[4] === 'ms';
    if (timing) tr.className = 'timing';
    for (let j = 0; j < 4; j++) {
      let value = row[j];
      if (timing && typeof value === 'number') value = (j === 3 && value > 0 ? '+' : '') + value + ' ms';
      const cell = node(!i || !j ? 'th' : 'td', value ?? (j === 3 && !timing ? '' : '—'));
      if (!i || !j) cell.scope = i ? 'row' : 'col';
      tr.append(cell);
    }
    table.append(tr);
  }
  panel.replaceChildren(pickers, table, ...notes.map(note => node('p', note)));
  if (focused === 'before' || focused === 'after') get(focused).focus({ preventScroll: true });
}

function showLines() {
  const run = state.run;
  const target = get('lines');
  const stick = target.scrollHeight - target.clientHeight - target.scrollTop < 12;
  const source = get('source').value;
  const query = get('query').value;
  const needle = query.toLowerCase();
  const focused = document.activeElement;
  filtered = [];
  let row = target.firstElementChild;
  for (const [index, line] of (run?.lines || []).entries()) {
    if (source && source !== line.source) continue;
    if (!(line.source + ' ' + line.message).toLowerCase().includes(needle)) continue;
    filtered.push(index);
    // Keep existing lines and focused traceback links in place as logs stream.
    while (row && (row.dataset.time !== line.time || row.children[1].textContent !== line.source ||
      row.lastElementChild.textContent !== line.message)) {
      const next = row.nextElementSibling;
      row.remove();
      row = next;
    }
    if (row) {
      row.dataset.index = index;
      row = row.nextElementSibling;
      continue;
    }
    const entry = node('div', undefined, 'line');
    entry.dataset.time = line.time;
    entry.dataset.index = index;
    const message = line.location ? button(line.message, () => send('source', { index: Number(entry.dataset.index) }), 'link') : node('span', line.message);
    message.dir = 'auto';
    entry.append(node('time', time(line.time)), node('span', line.source, 'source'), message);
    target.append(entry);
  }
  while (row) {
    const next = row.nextElementSibling;
    row.remove();
    row = next;
  }
  get('copyLines').disabled = !filtered.length;
  if (!filtered.length) {
    if (source || query) {
      const description = query ? `No log lines match “${query}”.` : `No lines from ${source}.`;
      const reset = button('Clear filters', () => {
        get('source').value = get('query').value = '';
        showLines();
        get('query').focus();
      }, 'link');
      target.append(node('p', description), reset);
      reset.id = 'reset';
      if (focused?.id === 'reset') reset.focus({ preventScroll: true });
    } else {
      const empty = state.hasApp ? 'Run an app or select Follow logs to see board output.' :
        'Open a folder with app.yaml or app/app.yaml to view logs.';
      target.append(node('p', run ? 'Waiting for board output…' : empty));
    }
  }
  if (stick) target.scrollTop = target.scrollHeight;
}

function renderPanel() {
  const { mode, run, board, busy } = state;
  const compare = mode === 'compare';
  get('logview').hidden = compare;
  get('comparison').hidden = !compare;
  get('history').setAttribute('aria-pressed', String(!compare));
  get('compare').setAttribute('aria-pressed', String(compare));
  get('context').hidden = get('copyLines').hidden = compare || !run;
  get('logs').hidden = compare || !!busy || !state.hasApp;
  get('logs').textContent = board && run && run.board.id !== board.id ? 'Follow ' + board.host : 'Follow logs';
  if (compare) return comparison();
  const changed = displayedId !== run?.id;
  if (changed) get('query').value = get('source').value = '';
  displayedId = run?.id;
  get('filters').hidden = !run;
  const title = run ? runTitle(run) + ' · ' + run.status : '';
  if (get('name').textContent !== title) get('name').textContent = title;
  get('retry').hidden = busy || run?.error?.code !== 'NO_CAMERA' || board?.id !== run.board.id;
  const select = get('source');
  const sources = [...new Set((run?.lines || []).map(line => line.source))];
  if (select.length !== sources.length + 1 || sources.some((s, i) => select.options[i + 1].value !== s)) {
    const current = select.value;
    select.replaceChildren(new Option('All sources',''), ...sources.map(s => new Option(s, s, false, s === current)));
  }
  showLines();
  if (changed) get('lines').scrollTop = get('lines').scrollHeight;
}

if (sidebar) {
  main.innerHTML = `
    <div id="folder" class="workspace"><bdi id="folderName"></bdi></div>
    <button id="workspace" class="workspace" title="Choose app workspace"><bdi id="workspaceName"></bdi></button>
    <button id="choose" title="Choose board">
      <span><strong id="model"></strong><bdi id="host"></bdi></span>
    </button>
    <p id="missing">Open a folder with app.yaml or app/app.yaml to run an app.</p>
    <div id="actions">
      <div class="row">
        <button id="run" class="primary"><span id="runLabel">Deploy and run</span></button>
        <button id="stop"><span id="stopLabel">Stop app</span></button>
      </div>
      <div class="row">
        <button id="check">Check app</button>
        <button id="debug">Debug Python</button>
      </div>
    </div>
    <div role="alert" id="error"></div>
    <nav aria-label="Board output">
      <button id="history">Board logs</button>
      <button id="compare">Compare runs</button>
    </nav>
    <h2 id="recentTitle">Recent runs</h2>
    <div id="recent"></div>
    <p id="empty">Check or run an app to see it here.</p>`;
  for (const [id, name] of Object.entries({
    folder: 'folder', workspace: 'folder', choose: 'board', run: 'play', stop: 'stop',
    check: 'check', debug: 'debug', history: 'logs', compare: 'compare',
  })) get(id).prepend(icon(name));
  for (const id of ['workspace', 'choose']) get(id).append(icon('down'));
} else {
  main.innerHTML = `
    <div class="toolbar">
      <nav aria-label="Board output">
        <button id="history">Logs</button><button id="compare">Compare runs</button>
      </nav>
      <div class="tools">
        <button id="logs">Follow logs</button>
        <button id="copyLines" aria-label="Copy logs" title="Copy logs"><span>Copy logs</span></button>
        <button id="context" title="Copy board details and filtered logs">Copy run context</button>
      </div>
    </div>
    <section id="logview">
      <div class="filters" id="filters">
        <span id="name" role="status"></span>
        <button id="retry" class="primary" hidden>Check again</button>
        <select aria-label="Log source" id="source"></select>
        <label for="query">Filter <input id="query" type="search" placeholder="e.g. camera"></label>
      </div>
      <div id="lines" tabindex="0" role="region" aria-label="Board log lines"></div>
    </section>
    <section id="comparison" aria-label="Compare runs" hidden></section>`;
  get('copyLines').prepend(icon('copy'));
  get('source').onchange = get('query').oninput = showLines;
  get('context').onclick = () => send('copy', { indices: filtered });
  get('copyLines').onclick = () => send('copyLines', { indices: filtered });
  get('retry').onclick = () => send('check');
}
for (const action of ['choose','workspace','run','debug','stop','check','history','compare','logs']) {
  if (get(action)) get(action).onclick = () => send(action);
}
window.addEventListener('message', event => {
  state = event.data;
  if (sidebar) renderSidebar();
  else renderPanel();
});
send('ready');
