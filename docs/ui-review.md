# QBoard interface review

Full review of the VS Code sidebar, Board Logs and Compare runs. Both webviews use plain JavaScript, CSS and VS Code theme tokens. Screenshots show the installed extension with simulated data.

[Compare runs](compare-runs-simulated.png) · [Board logs](board-logs-simulated.png) · [Camera check](camera-check-simulated.png)

## Scope

| Category | Evidence inspected | Result |
| --- | --- | --- |
| Typography | VS Code UI and editor fonts, run names, timestamps, units and long strings | 13px UI, 12px editor text in the tested profiles. Times and metrics use tabular numbers. |
| Surfaces | Selected rows, inputs, focus outlines, empty states, filters, errors and run comparison | Removed the blue edge. Kept input boundaries and keyboard focus. |
| Animations | Primary button press, hover, loading and reduced motion | Press feedback is immediate. The scale changes to 0.96 while held and stays at rest with reduced motion. No timed animation to replay. |
| Icons | Board and workspace pickers, actions, errors and copy controls | Inline SVGs inherit the theme. Failed checks keep a text label. |
| Performance | Appending and evicting log lines while a traceback has focus | Existing links retain focus and follow the new row index. |

## Changes

| Severity | Location | Before | After | Why |
| --- | --- | --- | --- | --- |
| HIGH | `media/board.js:166` | Every log update replaced the visible lines. | Reuse matching rows and update link indices. | Keyboard users can open a traceback while logs arrive. |
| MEDIUM | `media/board.css:61`, `extension/views.js:38`, `extension/extension.js:61` | Blue inset edges indicated selection even with the panel closed. | A fill and stronger label mark the visible view. Keyboard focus has its own outline. | Selection and focus have different meanings. |
| MEDIUM | `media/board.js:58`, `extension/extension.js:200` | A single workspace looked switchable. Stop remained available after stopping. | Offer a picker for multiple folders. Hide Stop after a confirmed stop in the session. | Actions reflect what can be changed. |
| MEDIUM | `media/board.css:27`, `media/board.css:91`, `media/board.js:26` | Boxed controls, text symbols and varying insets competed with the board name. | Group actions with space, consistent icons and one filled deployment action. | The target and the next action are easier to find. |
| MEDIUM | `media/board.css:44`, `media/board.css:119` | The selected failure icon and filter outline fell below 3:1 in one theme each. | Blend the theme error and focus colors with the foreground. | These cues stay visible on their actual backgrounds. |
| MEDIUM | `media/board.js:105`, `media/board.css:166` | Long run labels clipped and narrow comparisons split timing values. | Wrap labels over native selectors, group timings above metadata and reflow rows by panel width. | Both targets and their measurements remain readable at 200% zoom. |
| MEDIUM | `media/board.js:166`, `media/board.js:226`, `extension/extension.js:246` | Empty filters gave no direct recovery. Live updates repeated the run title. | Name the unmatched query, offer Clear filters, preserve focus, announce title changes only and distinguish copied context from copied logs. | Recovery and confirmation stay tied to the action. |
| LOW | `media/board.css:57`, `media/board.css:143`, `media/board.js:49` | Dense timestamps and metadata competed with source lines. | Use a compact clock, aligned source columns, muted metadata and wrapping for long values. | Easier scanning across rows. |
| LOW | `media/board.css:70` | Hover styles applied to every pointer. | Limit hover to capable devices. Respect reduced motion for press feedback. | Avoid persistent hover and unnecessary movement. |

## Considered and rejected

| Location | Candidate | Rejected because |
| --- | --- | --- |
| Active controls | Hide every outline | Keyboard navigation needs visible focus. |
| Run pickers | Replace selects with custom menus | Native selection already supports keyboard navigation. Only the displayed text needed to wrap. |
| Live output | Animate each incoming row | The repeated movement distracts from the line being read. |

## Verification

- `npm test` passed all 13 tests. `test/webview.html` passed in Chromium, including two lines with identical timestamps, focus retention, source index updates, HTML escaping and filter reset.
- `npm run package` and `npm pack --offline` built both packages. Their code matched the workspace. The VSIX ran in two isolated VS Code profiles on macOS.
- In Light Modern and Dark Modern, selected both simulated boards, retried a failed camera check, launched the app, opened a traceback, compared runs, filtered logs, cleared filters, stopped the app and resized the window.
- 276 browser cases passed with no warnings. Cases covered 200–480px sidebars, 200–1150px panels, 200% zoom, long names, German labels, mirrored layout, keyboard actions and reduced motion.

| Rendered contrast | Light Modern | Dark Modern |
| --- | ---: | ---: |
| Deploy and run | 6.31:1 | 4.53:1 |
| Selected failure icon | 3.69:1 | 4.01:1 |
| Filter focus outline | 7.34:1 | 3.52:1 |
| Input border | 3.50:1 | 3.97:1 |
| Filter placeholder | 6.58:1 | 5.73:1 |
| Traceback link | 5.94:1 | 7.16:1 |

**Verdict — Approve** for the tested desktop interface. **Not verified** on physical boards, Windows, Linux, screen readers, touch devices or other VS Code themes. The timing values in these captures are test data.
