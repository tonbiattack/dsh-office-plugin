# DSH Ox-Horse Office

[![npm](https://img.shields.io/npm/v/dsh-office-plugin)](https://www.npmjs.com/package/dsh-office-plugin)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

English | [简体中文](./README.zh.md)

DSH Ox-Horse Office is a Web UI plugin for [DeepSeek Harness (dsh)](https://github.com/deepseek-harness) that renders the live activity of your multi-agent sessions as a pixel-art office. Every agent session becomes an ox/horse worker with its own badge -- running agents type at their desks, idle ones wander and nap, and you are the boss, sitting in the corner office wearing a crown.

The UI follows the DSH language setting: Simplified Chinese, English, and Japanese are built in (registered through `@deepseek-ai/dsh-client-locale`).

> 🌟 **If this project made you smile or helped you out, please give it a Star -- it really helps, thank you!**

![Office entrance](assets/entry.png)

## Cast

| Role | Who | Where | Looks |
|---|---|---|---|
| **The Boss** | You, the user | Private corner office (bottom-right) | Dark-brown suit coat, gold trim, glasses, golden crown |
| **Department manager** | A root session (no parent) in a workspace | Department desk row inside the open office | Golden coat + orange foreman helmet |
| **Workers** | Child / grandchild subagent sessions | Desk grid inside their department | Randomly ox or horse; coat and accessories are stable per session id |

Sessions are arranged by **real hierarchy and project**: each workspace (project) becomes a department, root sessions are its managers, and children/grandchildren sit under their real parent (from `parentId`, `subagentCatalog`, and workspace membership). The current session is never treated as a global parent; an unresolvable parent is shown explicitly as "不明" (unknown). There is **no fixed 16-seat cap**: every session gets a dynamically sized desk, and large offices shrink the furniture scale instead of dropping running sessions. The legacy single-office view is still available by clearing the project/status filters.

## Features

### Project departments and hierarchy

- **Live hierarchy**: project → root → child → grandchild; departments are labeled with the project name and separated on the floor;
- **Real parent links**: parent/child wires and placement come from actual session data, never guessed from the selected session;
- **Live add / remove / switch**: new sessions appear at the door and take their seat, removed ones leave, and switching projects or filters re-flows the office;
- **Overview controls**: project filter, running-only toggle, search by name/project/role, and "全景" reset.

### Instruction and report animation

- **Parent → child instructions**: `send_message` calls and relayed agent messages fly a packet from the parent desk to the child desk;
- **Child → parent reports**: `subagent-settled` notices and subagent completions fly back to the parent;
- **Start / complete / error / approval-wait** are distinguished by packet color and label; approval waits fly toward the boss's office;
- **Real content only**: the body is read from actual tool arguments/messages; when it cannot be obtained it is labeled unknown instead of invented. Text is truncated locally and can be masked in settings;
- **Click a packet** (or open 📨 记录) to inspect the full event: sender, receiver, kind, time and body, with buttons to jump to either participant;
- Events are deduplicated by stable keys, so history reloads do not replay duplicates.

### Live office activity

- **Working / slacking**: a running session types at its desk with a scrolling-code screen and a blue glow; an idle one just sits, and after a while falls asleep at the desk (Zzz bubbles).
- **Speech bubbles**: streaming output, tools in flight, and latest reports surface as short bubbles. When the supervisor receives your new instruction it shouts "老板发话了，都给我干起来！" ("The boss has spoken -- back to work, everyone!") and calls every wandering worker back to their desk.
- **Idle wandering**: idle workers get up for coffee in the pantry, the whiteboard in the meeting room, or the sofa in the lounge -- with a one-liner like "grab a coffee" when they arrive.
- **Dashboard**: live counts of total / working / idle / queued workers.

### Click interactions

- **Click a worker**: an info card with species, status, title (supervisor / worker), and what it is doing right now.
- **Click a working worker's screen**: opens the **work monitor** window streaming that agent's activity -- thinking, output, tool calls, and reports -- with inline markdown (bold / inline code) support.

  ![Work monitor](assets/work-monitor.png)

- **Click the boss**: opens a mini input bar to issue orders directly to the current session (the supervisor) over the same channel as the main chat input. On success the bar collapses and the supervisor immediately shouts the order out; on failure the error shows inline in red and your draft is kept for retry.

  ![Issuing orders](assets/order-boss.png)

### Pending approvals

Whenever a session has a tool call awaiting approval, a question, or a plan review:

- that worker periodically bubbles "🙋 waiting for a decision";
- the office pops an approval card: approve / reject in place for approvals, or a "go handle" button that jumps to the native panel for questions and plan reviews;
- dismiss it with ✕ and that particular item stays quiet until it resolves; new items pop again.

### The corner office and the boss's daily routine

The boss (you) has a private office: an executive desk, a monitor, a gold-trimmed high-back chair, a bookshelf, plants, and a rug. The boss mostly works, with regular slacking:

- typing with a scrolling screen and a breathing golden glow while working;
- periodically napping face-down on the desk with lines like "☕ slacking off, do not disturb" or "let the workers run for a while";
- occasionally strolling inside the office -- flipping through files, checking reports, watering plants, eavesdropping at the door -- but **never stepping out**, and no worker ever wanders in.

### Camera

- Drag to pan, wheel to zoom (cursor-anchored), double-click to reset to full view;
- auto-fits when the panel resizes.

### Scalability and low-load mode

- Departments, desks and furniture scale dynamically; no session is dropped from the office;
- **Low-load mode** (⚙️ settings) caps the ticker at ~15fps; **reduced effects** skips particles, bubbles and wandering; **pause when hidden** stops the ticker while the tab is hidden or the panel is closed;
- Subscriptions are reference-counted through `sessions.retain` / release so closing the panel or dismissing a worker unsubscribes cleanly.

Measured pure-transform baseline (`pnpm test`, Node, 2026-12-16; hierarchy + seat plan + event extraction per round):

| Sessions | CPU per round | JS heap delta |
|---|---|---|
| 50 | ~1.5 ms | +3.6 MB |
| 200 | ~2.9 ms | +1.9 MB |
| 1000 | ~18.1 ms | +28.6 MB |

WebGL/GPU frame cost and browser memory are not measurable in headless Node; those numbers should be re-measured in a real browser with 50+ sessions when available. Hidden-tab rendering is stopped by the ticker pause above.

### Zero extra LLM calls

Opening, updating, zooming, inspecting work, and subagent notifications are pure read-only transforms of data DSH already has: the plugin never calls `prompt`/`answer` or starts a session for display. A mock-runtime regression test (`src/client/runtimeAdapter.test.ts`) asserts that display, updates, work monitoring and subagent-catalog notifications cause **zero** prompt/answer calls. Only explicit user actions (sending an order from the boss input, approving/rejecting) reach DSH's normal channel. **Read-only mode** disables sending and approving from the office entirely.

Real-device comparison (optional): there is no built-in per-request counter in DSH, so a manual check would compare the session's LLM request count before and after leaving the office open (for example via request logs or the provider dashboard). That comparison was **not performed** in this release; the automated mock-runtime test is the enforced guarantee.

## Installation

Prerequisite: the dsh CLI with the web profile (`dsh web`). Requires **dsh 0.2.2-rc.5 or newer**; the 0.1.5 client runtime contract is no longer supported.

```sh
# From npm (recommended)
dsh plugin --profile web add dsh-office-plugin

# From a local path
dsh plugin --profile web add ./office-plugin

# From a prebuilt tarball on GitHub Releases (no allowBuilds needed)
curl -LO https://github.com/geguanming/dsh-office-plugin/releases/latest/download/dsh-office-plugin.tgz
dsh plugin --profile web add ./dsh-office-plugin.tgz

# From git (requires allowBuilds in the profile's pnpm-workspace.yaml, see below)
dsh plugin --profile web add github:geguanming/dsh-office-plugin
```

Restart `dsh web` after installing (the plugin graph is read at startup). An "Office" entry appears at the top-right of the browser; click it to open the office panel on the right side while the conversation stays in the center column.

> Note: only `dsh plugin --profile web add` fully activates the two-half plugin; `--patch` with a file:/// URL loads the host half only and the browser code is never discovered.

> Installing from git pulls source and builds on install via the bundled `prepare` script; pnpm ≥10 blocks install-time build scripts. **The first install attempt fails by design**: the error prints an exact key (with the git source) to add to the `pnpm-workspace.yaml` in your profile directory (`~/.dsh/profiles/web`) before re-running the install command:
>
> ```yaml
> allowBuilds:
>   dsh-office-plugin@git+ssh://git@github.com/geguanming/dsh-office-plugin.git#<commit>: true
> ```
>
> Replace `<commit>` with the hash printed in the error. Note that the bare package name (`dsh-office-plugin: true`) does not work. To avoid the allowBuilds dance entirely, use the npm or tarball method above -- prebuilt artifacts, no on-install build.

## Uninstallation

```sh
dsh plugin --profile web remove dsh-office-plugin
```

Restart `dsh web`. If the office entry still shows up afterwards, also remove the `"dsh-office-plugin"` line from the `bundles` list in `~/.dsh/profiles/web/package.json` and restart again.

## Usage guide

1. Start `dsh web` with the plugin installed, then click the office entry at the top-right;
2. The left session sidebar auto-collapses for a wider view and restores when you close the panel;
3. Read the room: the dashboard plus lit/dark screens tell you the global state at a glance; use the top-right controls for project departments, search, and running-only view;
4. Click a worker for its info card, click a lit screen for the work monitor, click a flying packet or open 📨 记录 to inspect real instructions/reports;
5. Click the boss to issue an order, or handle approvals right from the pop-up card (disabled in read-only mode);
6. Double-click the canvas any time to return to the full view.

## Localization

The plugin registers `zh`, `en`, and `ja` dictionaries under the `dsh-office` namespace via `ctx.locale.register` and follows the active DSH language at runtime. All UI labels, status text, event kinds, room/department labels, and speech bubbles are translated; switching the language in DSH updates the office without a reload. When the locale service is unavailable, the plugin falls back to Simplified Chinese.

## Development

```sh
pnpm install
pnpm run build       # tsdown dual config: host half -> lib/index.js, browser half -> lib/client.js
pnpm run watch
pnpm run typecheck
```

This is a dsh "two-half" plugin:

- **Host half** (`src/index.ts`): exists only to appear in the host's cordis load table;
- **Browser half** (`src/client/`): discovered via the `dsh.client` declaration in `package.json`, served by the loader as a single file at `/plugins/<id>/client.js`.

Two hard constraints (read [CLAUDE.md](./CLAUDE.md) before changing the build):

- `client.js` must be a single-file CJS bundle wrapped in the `window.__ModuleLoader__.load` banner (`inlineDynamicImports: true` -- pixi.js has dynamic imports that would otherwise split chunks and 404);
- the external list in `tsdown.config.ts` must track `PLATFORM_MODULES` from `packages/client/web/src/platform.ts` in the dsh repo, and `src/client/runtimeTypes.ts` is a hand-aligned local type face of `@deepseek-ai/dsh-client-runtime`.

## Acknowledgements

- [pixi.js](https://pixijs.com/) (MIT) -- WebGL rendering
- Inspired by every agent earnestly grinding away in the office
