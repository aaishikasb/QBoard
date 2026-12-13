'use strict';

const { randomBytes } = require('node:crypto');

// Resolve only local app files, never arbitrary paths from board output.
function location(message) {
  const match = message.match(/(?:^|[\s"/])((?:python|sketch)\/[\w./ -]+\.(?:py|ino|cpp|h|hpp|c))(?::|", line )(\d+)\b/);
  if (!match || match[1].split('/').includes('..')) return;
  const line = Number(match[2]);
  if (Number.isSafeInteger(line) && line > 0) return { file: match[1], line };
}

function createPanel(context, kind, action, onVisibilityChange) {
  const vscode = require('vscode');
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  let panel, current;

  function update(state) {
    current = state;
    if (!panel?.visible) return;
    if (state.run) {
      const lines = state.run.lines.map(line => ({ ...line, location: location(line.message) }));
      state = { ...state, run: { ...state.run, lines } };
    }
    panel.webview.postMessage(state);
  }

  const provider = {
    resolveWebviewView(view) {
      panel = view;
      const webview = view.webview;
      webview.options = { enableScripts: true, localResourceRoots: [media] };
      const resource = name => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
      const nonce = randomBytes(16).toString('hex');
      webview.onDidReceiveMessage(message => {
        if (message.action === 'ready') {
          update(current);
          onVisibilityChange?.();
        }
        else action(message.action, message);
      });
      view.onDidChangeVisibility(() => {
        if (view.visible) update(current);
        onVisibilityChange?.();
      });
      view.onDidDispose(() => {
        if (panel !== view) return;
        panel = undefined;
        onVisibilityChange?.();
      });
      webview.html = `<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${resource('board.css')}">
</head>
<body class="${kind}"><main></main><script nonce="${nonce}" src="${resource('board.js')}"></script></body>
</html>`;
    },
  };
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('qboard.' + kind, provider, {
    webviewOptions: { retainContextWhenHidden: true },
  }));
  return { update, get visible() { return !!panel?.visible; } };
}

module.exports = { createPanel, location };
