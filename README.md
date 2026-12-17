<div align="center">

<img src="docs/images/hero-en.png" alt="SessionZero — Every Session. Zero Clutter." width="100%" />

<br />

<h1 align="center">SessionZero</h1>

**Every Session. Zero Clutter.**

[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.3-4f46e5?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![npm](https://img.shields.io/npm/v/dsh-sessionzero?style=flat-square&label=npm&color=cb3837&logo=npm)](https://www.npmjs.com/package/dsh-sessionzero)
[![License](https://img.shields.io/badge/License-MIT-16a34a?style=flat-square)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/Cbdlll/dsh-sessionzero?style=flat-square&color=f59e0b)](https://github.com/Cbdlll/dsh-sessionzero/stargazers)

**DSH PLUGIN**

Take control of your conversations.  
Delete archived and unarchived conversations with ease.

**English** · [简体中文](README.zh-CN.md)

</div>

---

## Why SessionZero

DSH ships with **archive**, not delete. Archived sessions stay on disk forever, and removing the local files by hand leaves broken rows behind.

SessionZero gives the sidebar a real, safe **Delete session…** action: it removes the local session record and its bookkeeping, cleans up after live agents and subagents, and refreshes the UI so deleted conversations never come back as “Ungrouped” ghosts.

## Highlights

| | Capability | What it does |
|---|---|---|
| 🗑️ | **True deletion** | Permanently removes the local session record, projection cache, and workspace bookkeeping. |
| 🗂️ | **Any session** | Delete open, running, archived, or file-less sessions — with clear warnings before irreversible actions. |
| 🌲 | **Subagent cascade** | Removes `origin: "subagent"` descendants with the parent; ordinary forks stay untouched. |
| 🧹 | **No ghost rows** | Refreshes the Client list and cleans stale markers so deleted sessions never return under “Ungrouped”. |

## Install

```bash
dsh plugin --profile desktop add dsh-sessionzero
```

The plugin is published on npm as [`dsh-sessionzero`](https://www.npmjs.com/package/dsh-sessionzero) (`1.0.0`). Replace `desktop` with your profile name, then restart DSH normally.

<details>
<summary>Install from GitHub source or a local checkout</summary>

```bash
dsh plugin --profile desktop add github:Cbdlll/dsh-sessionzero
```

```bash
dsh plugin --profile desktop add /absolute/path/to/SessionZero
```

</details>

## Usage

1. Open the `…` menu on a sidebar session.
2. Click **Delete session…**.
3. Review the confirmation dialog — it shows the session title and warns when the session is open/running or archived.
4. Click **Delete permanently**. This cannot be undone.

> [!WARNING]
> Deleting the session you are viewing closes it. A running task is interrupted. If the session cannot be stopped or flushed, SessionZero aborts and reports failure rather than leaving a half-deleted state.

## Compatibility

| | |
|---|---|
| DeepSeek Harness | **`0.3.0-rc.3`** |
| Client | Web / Desktop |
| Session storage | Default JSONL directory layout |
| Platforms | Developed and tested on macOS; other platforms are unverified |

## How it works

- **Host (`index.js`)**
  - Registers same-origin `POST /api/sessionzero`.
  - Stops the parent Agent before enumerating subagents, closes child admission, and re-reads the session tree.
  - Cancels and waits for agents, flushes and detaches live Sessions, then removes the `realpath`-verified session directory.
  - Cleans workspace accounting, archive/pin sets, and broadcasts `api-session/removed`.
  - Serializes requests and rejects cross-site browser POSTs with Origin / Content-Type checks.
- **Client (`client.js`)**
  - Contributes the menu item through the official `sidebar.workspaces.session.menu.item` slot.
  - Renders the confirmation dialog through `shell.overlay`.
  - Calls `ctx.sessions.refresh()` after deletion so cold sessions cannot remain as stale rows.
  - Blocks double submit, Escape, backdrop close, and repeat actions while deleting.

## Safety and limits

- **Deletion is irreversible.** Export or back up important conversations first.
- Supports the default JSONL session directory layout only; other persistence backends are refused.
- Projection-cache cleanup assumes the default `$DSH_HOME/storages` path and does not reach into the running cache service's in-memory rows.
- Ordinary fork children are preserved; only `origin: "subagent"` descendants are cascaded.
- Scheduled tasks, external attachments, cloud sync copies, and system backups are not removed.
- DSH `0.3.0-rc.3` has a known harmless `agent/disposed` listener TypeError in `dsh-subagent` when a local activation closes. SessionZero keeps the normal disposal path and narrowly filters only that exact known warning while enabled; unrelated warnings still pass through.
- Independent community plugin. Not affiliated with or endorsed by DeepSeek.

## Development

Requires Node.js 24+:

```bash
node --test test/delete.test.mjs
```

Tests cover subagent cascade + fork preservation, cross-site request rejection, missing-location failure, and symlink path-escape rejection.

```text
SessionZero/
├── index.js            Host plugin and deletion logic
├── client.js           Web menu item and confirmation dialog
├── cordis.patch.yml    DSH bundle patch
├── locale/             Plugin Manager title and description (en / zh)
├── docs/images/        README hero visual
├── test/               Deletion flow tests
├── README.md           English
├── README.zh-CN.md     Chinese
└── LICENSE
```

## License

MIT © 2026 [Cbdlll](https://github.com/Cbdlll)
