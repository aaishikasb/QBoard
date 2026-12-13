# QBoard

This is a Node.js CommonJS CLI and desktop VS Code extension for Arduino UNO Q and VENTUNO Q. Use npm and Node 20.11 or newer. No runtime packages are required.

- Run `npm test` for CLI, deployment, history, debug relay and transport checks. The board receiver tests need Python 3. The relay test uses ephemeral loopback sockets.
- Open `test/webview.html` in a browser after changing log rendering. It should show “Passed” after checking keyboard focus, source links, log escaping and filter reset.
- Run `npm run package` with `vsce` on PATH for the VSIX and `npm pack` for the CLI. Use an isolated VS Code profile when testing installation.
- Read [README.md](README.md) for board setup and commands. Test changes through both `bin/qboard.js` and `extension/extension.js`, which share `lib/commands.js`.
- Keep board selection explicit. Viewing saved results must never change the deployment target. Keep remote debug access on loopback, and keep the original workspace files intact.
- Hardware tests require a prepared board. Distinguish simulated transport tests from on-device validation.
