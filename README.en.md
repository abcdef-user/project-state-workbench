# Project State Workbench

[简体中文](README.md)

**The conversation is the basic unit of collaboration between people and AI. The project is where the work of many conversations accumulates and continues.**

Many conversations may each hold a part of the project, yet no single conversation may contain the whole.

Project State Workbench stores tasks, findings, decisions, and references to project files locally. People can organize the project in a browser. In conversations with shared state enabled, AI can consult earlier work and record new contributions.

[Read the design philosophy](docs/design-philosophy.en.md)

**Source version 0.2.0** adds conversation handoffs, a searchable contribution library and a recycle bin. Capture findings and references before defining tasks. Installer downloads follow their own release versions.

## Download and install

- **Codex · Windows x64**. Install Codex, then double-click the installer. Restart Codex and select **共享状态** in a new conversation. Open **共享状态工作台** from the Windows Start menu. [Download the Codex installer](https://github.com/abcdef-user/project-state-workbench/releases/latest/download/Project-State-Workbench-Setup-windows-x64.exe)
- **DeepSeek Harness Desktop · Windows x64**. Quit DSH completely and double-click the installer. Reopen DSH and enter `/shared on` in a conversation. [Download the DSH Desktop installer](https://github.com/abcdef-user/project-state-workbench/releases/latest/download/Project-State-Workbench-DSH-Setup-windows-x64.exe)
- **DeepSeek Harness Web / WSL**. Add the downloaded `.tgz` file in the DSH plugin manager and enable the plugin. Restart the DSH profile and enter `/shared on` in a conversation. [Download the DSH plugin package](https://github.com/abcdef-user/project-state-workbench/releases/latest/download/dsh-shared-state.tgz)

The Codex installer includes Node.js, the MCP server, and the browser workbench. Both Windows installers are unsigned.

[Installation guide](installer/README.md) · [Release notes and SHA-256](https://github.com/abcdef-user/project-state-workbench/releases/latest)

## Start collaborating

1. Open a conversation in your project directory, enable shared state, and ask the AI to record the current task, completed work, and the next step.
2. Open another conversation in the same workspace, enable shared state, and ask the AI to read the project's records and continue the work.

You can also open the same workspace in the local browser workbench to review or edit its records. In DSH, use `/shared workspace <absolute path>` to specify the workspace for a conversation.

## Run from source

Node.js `24.2.0` or newer is required. The development environment was tested with `24.18.1`.

```powershell
npm ci --ignore-scripts
npm start
```

On Windows, `npm start` launches the local backend and opens the system browser at `127.0.0.1:8769` by default. You can also double-click `启动工作台.cmd`. The launcher avoids an occupied port and reuses an existing instance for the same data directory. If Node.js is missing, it reports the problem instead of downloading a runtime.

On other systems, run `npm run serve` in the foreground and open the URL printed by the process. The folder picker, desktop entry, and WSL integration remain Windows-specific; full cross-platform support is not claimed.

## Shared State for People and AI

MCP clients that expose prompts can run `shared_on`, `shared_off`, and `shared_status`.

The MCP entry point is:

```text
node server/src/mcp-server.js
```

Set `PROJECT_STATE_ROOT` to a stable state directory in the MCP host. The `storageRoot` in `workbench/workbench.json` must point to the same directory. Start from `workbench/workbench.example.json`; the live configuration is local and should not be committed. Differently configured copies may create separate databases, so do not assume they share records by default.

After the user explicitly enables sharing for the current conversation, an AI client calls `project_open_session`. The returned token is held in memory and scopes subsequent reads and writes; `project_close_session` ends that access. `actorId` labels a declared collaborator and is not an authenticated identity. The server also cannot establish that a model obtained genuine consent; that depends on host controls and collaboration discipline.

Available tools cover sessions, surface reads, batched updates, task claims and completion, artifact observations, operation results, decisions, and history. Batch calls reduce round trips, while version checks surface concurrent edits. See [AI collaboration](docs/ai-collaboration.md).

## Workbench and Storage

The workbench edits tasks, acceptance criteria, discussions and decisions, principles, and settings, and shows event history. It polls every 15 seconds while visible; it is not a push-based real-time system. It also exports a readable state mirror into the project directory. That mirror contains recorded content and remains private project data.

Each workspace has its own SQLite store for tasks, claims, decisions, file-hash observations, operation results, and event history. Opening a directory shows the state already recorded for that workspace. WSL processes use native Linux paths and their own database files; a combined view does not mean a shared database.

Optional read-only viewing can forward only the viewer port `8770` through Tailscale Serve. Never expose the editor port `8769`, and do not enable public Funnel by default. The viewer checks the user identity inserted by Serve, permits a GET whitelist, and blocks writes. The trust boundary is loopback plus correct Serve configuration, not cryptographic proof that every header came from Serve. Same-user local processes are not treated as an isolated adversary. TLS depends on the Serve setup.

## Privacy Boundaries

The software has no built-in cloud sync, model calls, API-key requirement, analytics telemetry, or third-party frontend CDN. Installing dependencies, using GitHub, and optionally using Tailscale still contact third parties. SQLite databases and logs are not encrypted at rest by default. Release source excludes user databases, chat logs, project directories, private configuration, accounts, real network addresses, bundled Node runtimes, and old installers.

Read [Privacy](PRIVACY.md), [Security](SECURITY.md), and [Private Viewing](docs/private-viewing.md) before exposing a workspace beyond the local machine.

## Repository Layout

```text
core/                Host-neutral SQLite kernel
server/              MCP stdio server and JSON CLI
dsh/                 Optional DeepSeek Harness adapter
workbench/app/       Local web workbench and Windows entry points
docs/                Usage, architecture, and collaboration notes
```

## Validation Status

On Windows, 65 core/MCP/real-Harness tests, 22 workbench checks and 19 read-only checks passed. The dependency audit reported no known vulnerabilities at check time. See [RELEASE_CHECKS.md](RELEASE_CHECKS.md) for limits and reproduction commands.

## More Documentation

- [Getting started](docs/getting-started.md)
- [Architecture](docs/architecture.md)
- [AI collaboration](docs/ai-collaboration.md)
- [Private read-only viewing](docs/private-viewing.md)
- [Contributing](CONTRIBUTING.md)

The project uses the MIT license in `LICENSE`. Development is led by the user's organization with Codex and DeepSeek assistance; DeepSeek contributed to the frontend and documentation. This does not imply official partnership or security certification by Apple, OpenAI, DeepSeek, or Tailscale.


Use `npm run stop` to stop the verified instance for the configured data directory before changing its configuration. Restarting with `npm start` reuses a running instance. MCP responses may be forwarded by the AI host to its selected model provider; local persistence does not by itself keep AI context on-device. See [release checks](RELEASE_CHECKS.md) for the verified scope.
