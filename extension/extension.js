'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { execute } = require('../lib/commands');
const store = require('../lib/history');
const { createPanel, location } = require('./views');

function activate(context) {
  const { window, workspace, commands } = vscode;
  const { subscriptions, workspaceState } = context;
  const status = window.createStatusBarItem(vscode.StatusBarAlignment.Left, 30);
  status.command = 'qboard.choose';
  status.tooltip = 'Choose deployment board';
  subscriptions.push(status);

  let folder = workspace.workspaceFolders?.find(hasApp) || workspace.workspaceFolders?.[0];
  let board = workspaceState.get('board');
  let selected, live, operation, updateTimer, debugSession;
  let preparing = false;
  let mode = 'logs';
  let pair = [];
  let errorMessage = '';
  let history = [];
  const stopped = new Set();

  function hasApp(item) {
    return ['app.yaml', 'app/app.yaml'].some(name => fs.existsSync(path.join(item.uri.fsPath, name)));
  }

  function reload() {
    history = folder ? store.history(folder.uri.fsPath) : [];
    if (selected && selected !== live && !history.some(item => item.id === selected.id)) selected = undefined;
    if (!selected && history.length) selected = store.read(folder.uri.fsPath, history[0].id);
    commands.executeCommand('setContext', 'qboard.hasApp', !!folder && hasApp(folder));
    render();
  }

  function render(outputOnly = false) {
    clearTimeout(updateTimer);
    updateTimer = undefined;
    status.text = board ? '$(plug) ' + board.model + ' · ' + board.host : '$(plug) Choose board';
    if (folder && hasApp(folder)) status.show();
    else status.hide();
    const runs = live ? [store.summary(live), ...history.filter(item => item.id !== live.id)] : history;
    const finished = runs.filter(run => run.command === 'run' && Number.isFinite(run.launchMs));
    const latest = finished.find(run => run.board.id === board?.id);
    let comparison;
    if (mode === 'compare' && finished.length >= 2) {
      if (pair.length !== 2 || !pair.every(id => finished.some(run => run.id === id))) {
        pair = [finished[1].id, finished[0].id];
      }
      comparison = store.compare(...pair.map(id => finished.find(run => run.id === id)));
    }
    const current = selected?.id === live?.id ? live : selected;
    const state = {
      board, mode, app: folder?.name, busy: operation?.command, phase: live?.status,
      runs, selected: current?.id, error: errorMessage, comparison,
      hasApp: !!folder && hasApp(folder), multipleFolders: workspace.workspaceFolders?.length > 1,
      outputVisible: output.visible, canStop: !!latest && !stopped.has(latest.id),
    };
    if (!outputOnly) controls.update(state);
    output.update({ ...state, run: current });
  }

  function showPanel() {
    return commands.executeCommand('qboard.output.focus', { preserveFocus: true });
  }

  function settings() {
    const config = workspace.getConfiguration('qboard', folder?.uri);
    return { cwd: folder?.uri.fsPath, adb: config.get('adbPath'), camera: config.get('requireCamera') };
  }

  async function choose() {
    const choices = [{ label: '$(remote) Connect over SSH…', description: 'user@host' }];
    try {
      const devices = await window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Finding USB boards' },
        () => execute('boards', settings()));
      for (const item of devices) {
        choices.unshift({ label: item.model + ' · ' + item.host, description: item.id, board: item });
      }
    } catch (error) {
      choices.push({ label: '$(gear) Configure ADB', detail: error.message, settings: true });
    }
    if (board?.id.startsWith('ssh:')) choices.unshift({ label: board.host, description: board.id, board });
    const pick = await window.showQuickPick(choices, {
      placeHolder: choices.some(item => item.board) ? 'Choose a deployment board' : 'No USB boards found. Connect a board with a data cable or use SSH.',
    });
    if (!pick) return;
    if (pick.settings) return commands.executeCommand('workbench.action.openSettings', 'qboard.adbPath');
    let next = pick.board;
    if (!next) {
      const host = await window.showInputBox({ prompt: 'Enter the SSH user and host. Set up SSH keys and verify the host first.', placeHolder: 'arduino@motherbox.local' });
      if (!host) return;
      [next] = await execute('boards', { board: 'ssh:' + host.trim() });
    }
    if (operation) await interrupt();
    board = next;
    await workspaceState.update('board', board);
    render();
    return board;
  }

  async function attachDebugger(event, current) {
    const ok = await vscode.debug.startDebugging(folder, {
      name: 'Python · ' + board.host, type: 'debugpy', request: 'attach',
      connect: { host: event.host, port: event.port },
      pathMappings: [{ localRoot: event.localRoot, remoteRoot: event.remoteRoot }],
      qboardRun: current.id,
    });
    if (!ok) throw new Error('VS Code could not attach. Check the Python Debugger extension and board logs.');
  }

  subscriptions.push(vscode.debug.onDidStartDebugSession(session => {
    if (live && session.configuration.qboardRun === live.id) debugSession = session;
  }));
  subscriptions.push(vscode.debug.onDidTerminateDebugSession(session => {
    if (session === debugSession) {
      debugSession = undefined;
      if (operation?.command === 'debug') operation.controller.abort();
    }
  }));

  async function interrupt() {
    const pending = operation;
    if (!pending) return;
    pending.controller.abort();
    if (debugSession) await vscode.debug.stopDebugging(debugSession);
    await pending.promise.catch(() => {});
  }

  async function prepare(command) {
    if (!folder) throw new Error('Open a folder containing app.yaml or app/app.yaml.');
    if (!board && !(await choose())) return;
    if (operation) {
      const debug = operation.command === 'debug';
      const launching = !['Launched','Logs'].includes(live?.status);
      if (command !== 'stop' && launching) throw new Error('Wait for the current operation to finish or cancel it.');
      await interrupt();
      if (command === 'stop' && (debug || launching)) return;
    }
    if (command === 'debug' && !vscode.extensions.getExtension('ms-python.debugpy')) {
      const action = await window.showErrorMessage('Debug Python requires the VS Code Python Debugger extension.', 'Open Python Debugger');
      if (action) await commands.executeCommand('extension.open', 'ms-python.debugpy');
      return;
    }
    if (['deploy','run','debug'].includes(command)) {
      const docs = workspace.textDocuments.filter(doc => doc.isDirty && workspace.getWorkspaceFolder(doc.uri) === folder);
      for (const doc of docs) if (!await doc.save()) throw new Error('Save ' + doc.fileName + ' before deploying.');
    }
    return { ...settings(), board: board.id, follow: true };
  }

  async function start(command) {
    if (preparing) return;
    let opts;
    preparing = true;
    try {
      opts = await prepare(command);
    } finally {
      preparing = false;
    }
    if (!opts) return;
    const controller = new AbortController();
    opts.signal = controller.signal;
    const pending = { command, controller };
    operation = pending;
    mode = 'logs';
    pair = [];
    if (command !== 'stop') showPanel();
    render();
    function eventReceived(event) {
      if (event.type === 'status') {
        if (!live) {
          live = { ...event.run, lines: [] };
          selected = live;
        }
        Object.assign(live, event.run);
        board = live.board;
        render();
      } else if (event.type === 'line') {
        if (live.lines.length === 500) live.lines.shift();
        live.lines.push(event.line);
        const metrics = event.line.source === 'Python' && store.parseMetrics(event.line.message);
        if (metrics) live.metrics = metrics;
        const visible = mode === 'logs' && selected?.id === live.id;
        if (visible || (metrics && mode === 'compare')) {
          updateTimer ??= setTimeout(() => render(true), 120);
        }
      } else if (event.type === 'debug') {
        attachDebugger(event, live).catch(error => { report(error); controller.abort(); });
      }
    }
    try {
      pending.promise = execute(command, opts, eventReceived);
      const result = await pending.promise;
      if (command === 'stop') {
        const latest = history.find(run => run.board.id === result.board.id && run.command === 'run' && Number.isFinite(run.launchMs));
        if (latest) stopped.add(latest.id);
        window.showInformationMessage(`${result.app} stopped on ${result.board.host}.`);
      } else if (selected?.id === result.id) selected = result;
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (operation === pending) {
        live = undefined;
        operation = undefined;
        reload();
      }
    }
  }

  function report(error) {
    errorMessage = error.message;
    render();
    // A recorded failure already has a visible log and an inline alert.
    if (error.runId && selected?.id === error.runId) showPanel();
    else window.showErrorMessage(error.message);
  }

  async function action(name, data = {}) {
    try {
      errorMessage = '';
      if (name === 'choose') {
        if (preparing) return;
        if (operation && !['Launched','Logs'].includes(live?.status)) throw new Error('Stop the current operation before changing boards.');
        await choose();
      } else if (name === 'compare' || name === 'history') {
        if (name === 'compare' && data.pair?.length === 2 && data.pair[0] !== data.pair[1]) pair = data.pair;
        mode = name === 'compare' ? 'compare' : 'logs';
        reload();
        await showPanel();
      } else if (name === 'select') {
        selected = live?.id === data.id ? live : store.read(folder.uri.fsPath, data.id);
        mode = 'logs';
        render();
        await showPanel();
      } else if (name === 'copy' || name === 'copyLines') {
        if (!selected) throw new Error('Select a run to copy its output.');
        const lines = Array.isArray(data.indices) ? data.indices.map(i => selected.lines[i]).filter(Boolean) : selected.lines;
        const text = name === 'copy' ? store.context(selected, lines) :
          lines.map(line => [line.time, line.source, line.message].join('  ')).join('\n');
        await vscode.env.clipboard.writeText(text);
        const copied = lines.length === 1 ? '1 log line' : `${lines.length} log lines`;
        window.setStatusBarMessage(name === 'copy' ? `Copied run context with ${copied}` : `Copied ${copied}`, 2500);
      } else if (name === 'source') {
        const item = location(selected?.lines[data.index]?.message || '');
        if (!item) return;
        const base = folder.uri.fsPath;
        const app = fs.existsSync(path.join(base,'app.yaml')) ? base : path.join(base,'app');
        const position = new vscode.Position(item.line - 1, 0);
        await window.showTextDocument(vscode.Uri.file(path.join(app, item.file)), { selection: new vscode.Range(position, position) });
      } else if (name === 'workspace') {
        const picked = await window.showWorkspaceFolderPick({ placeHolder: 'Choose the Arduino app workspace' });
        if (picked && !operation && !preparing) { folder = picked; selected = undefined; reload(); }
      } else if (['run','debug','check','stop','deploy','logs'].includes(name)) {
        await start(name);
      }
    } catch (error) { report(error); }
  }

  const controls = createPanel(context, 'controls', action);
  const output = createPanel(context, 'output', action, () => render());
  for (const name of ['choose','check','deploy','run','debug','stop','logs','history','compare','copy']) {
    subscriptions.push(commands.registerCommand('qboard.' + name, () => action(name)));
  }
  const watcher = workspace.createFileSystemWatcher('**/app.yaml');
  subscriptions.push(watcher, watcher.onDidCreate(reload), watcher.onDidDelete(reload),
    workspace.onDidChangeWorkspaceFolders(() => {
      if (!workspace.workspaceFolders?.includes(folder)) {
        operation?.controller.abort();
        folder = workspace.workspaceFolders?.[0];
        selected = undefined;
      }
      reload();
    }),
    { dispose() { clearTimeout(updateTimer); operation?.controller.abort(); } });
  reload();
}

module.exports = { activate };
