# QBoard

Deploy, run and debug apps on **Arduino UNO Q** and **VENTUNO Q** from VS Code or the `qboard` CLI. The board needs Python 3 and [Arduino App CLI](https://docs.arduino.cc/software/app-lab/cli/cli). Desktop Arduino App Lab is optional.

QBoard is proprietary. See the [license](https://github.com/aaishikasb/QBoard/blob/main/LICENSE) for permission and attribution requirements before using or redistributing the extension or CLI.

## Run an app in VS Code

1. In desktop VS Code 1.96 or later, choose **Extensions → Install from VSIX…** and select `qboard.vsix`.
2. Open a trusted folder with `app.yaml` and `python/main.py` at the root or under `app/`. Sketches also require `sketch/sketch.ino` and `sketch/sketch.yaml`.
3. Open **QBoard → Choose board**.
   - **USB** — Add `adb` to your PATH or set `qboard.adbPath`.
   - **SSH** — Verify key-based login, then select **Connect over SSH** and enter `user@host`.
4. Select **Check app**, then **Deploy and run**. QBoard saves your changes and streams output to **Board Logs**. Click a traceback link to open the local source.

**Use a unique project folder name.** QBoard uses it to select the deployment directory. Redeploying replaces edits made on the board but preserves top-level `data/`, `.cache/` and `.env` files. Keep secrets outside the app folder because QBoard can upload files excluded by `.gitignore`.

## CLI and coding agents

Install the CLI with Node.js 20.11 or later.

```sh
npm install --global ./qboard-0.1.0.tgz
```

Run commands from your app workspace to share history with VS Code. Replace `usb:SERIAL` with an ID from `qboard boards` or use `ssh:user@host`.

```sh
qboard boards --json
qboard check --board usb:SERIAL --json
qboard run --board usb:SERIAL --follow
qboard stop --board usb:SERIAL
qboard history --json
```

`run` deploys before starting. Ctrl+C stops streaming logs and leaves the app running. For automation, use `--json` and check the exit code. Streams emit one JSON object per line.

## Debug Python

Install Microsoft's **Python Debugger** extension, stop the app, set a breakpoint and select **Debug Python**. QBoard starts a separate copy. The board needs Docker access, a writable app mount and permission to install `debugpy`. For sketches, use compiler and serial output in **Board Logs**.

## Compare runs

Run the app on each board, then select **Compare runs**. Launch time includes compilation and dependency downloads. To compare inference times, have your app print its measurements in this format.

```text
QBOARD_METRICS {"model":"classifier-v1","input":"frames-v1","samples":100,"warmup":10,"medianMs":31,"p95Ms":39}
```

QBoard calculates inference differences only when the model, input, sample count and warm-up count match.
