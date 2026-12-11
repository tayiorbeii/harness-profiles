# Pi shared-auth gate (Stage A) — native lock identity

Scope: Pi 1.4.0 (the only release under `~/.pi/agent/install/releases/`), darwin, Node v24. Installed source and docs only; synthetic fixtures in temp dirs; no real `~/.pi/agent` file opened. Receipt: [native-context-stage-a-probe.json](native-context-stage-a-probe.json), produced by `node probes/native-context/auth-lock-probe.mjs`.

Source root below: `~/.pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent/`. The `pi` launcher runs `dist/bundle/cli.js`; its bundled `FileAuthStorageBackend` (`dist/bundle/chunks/chunk-N43LRJ4N.js`) has the same `lockSync(path,{realpath:!1})` as the unbundled `dist/core/auth-storage.js` that the probe imports.

## Probe results (installed `FileAuthStorageBackend`)

| Scenario | Lock identity | Result |
| --- | --- | --- |
| (a) two per-file `auth.json` symlinks, in-process | per alias | B entered while A held its lock; B's update lost; links retained |
| (a) two profile aliases, two processes | per alias | `A.sawBDoneWhileLocked=true`; survivors `[a, seed]` — **lost update** |
| (a) profile alias vs ordinary session (`PI_CODING_AGENT_DIR=base`), two processes | alias vs base | **lost update** — aliasing also breaks ordinary native sessions |
| canonical: both processes on the base path | same | B waited ~2.7 s; survivors `[a, b, seed]` — safe |
| canonical, in-process nested | same | inner writer gets `ELOCKED`, no loss |
| (c) also symlink `auth.json.lock` | dangling link | `ELOCKED` whether or not base is locked → profile unusable; depends on proper-lockfile internals. Rejected |
| native write through alias | — | link kept, target mode `600` kept |
| target replaced by rename | — | alias sees the new content; link kept |
| target missing (dangling alias) | — | Pi `ensureFileExists` writes `{}` **through the link, creating the base `auth.json`** (`dist/core/auth-storage.js:40-43`) |
| cleanup | — | unlinking the verified owned link keeps the target |

## Supported controls in 1.4.0

- Agent dir: `PI_CODING_AGENT_DIR`, else `~/.pi/agent` (`dist/config.js:491-497`). `auth.json`, `models.json`, `settings.json` are `join(agentDir, …)` (`dist/config.js:503-513`).
- CLI/TUI/RPC wiring: `dist/core/agent-session-services.js:55-60` derives `authPath`/`modelsPath` from `agentDir`; `dist/main.js:468` uses `getAgentDir()`; `main(args, options)` accepts only `extensionFactories` (`dist/main.js:450-454`). `dist/cli/args.js` has no agent-dir, settings-path or auth-path flag.
- Lock: `dist/core/auth-storage.js:32` only `normalizePath`s the path (no canonicalization); `:50` `lockSync(path, {realpath:false})`; `:91-96` `lock(this.authPath, {realpath:false, …})`.
- MCP auth: `McpOAuthCredentialStore` uses `join(getAgentDir(), "mcp-auth.json")` and refresh-lock dir `getAgentDir()` (`dist/extensions/mcp/oauth.js:82-138`). `mcp.json` is read only from the agent dir and a trusted project (`dist/extensions/mcp/config.js:108-109`).
- SDK only: `ModelRuntime.create({authPath, modelsPath, credentials})` (`dist/core/model-runtime.js:79-81`). `CHANGELOG.md:1379`: `AuthStorage` and its backends are no longer exported. The CLI cannot receive either.
- Sessions are independently relocatable: `--session-dir` > `PI_CODING_AGENT_SESSION_DIR` > `sessionDir` setting (`dist/main.js:551-554`, `docs/cli.md:96-97`, `docs/environment-variables.md:81-82`).
- Resource curation flags: `--no-extensions`/`-e`, `--no-skills`/`--skill`, `--no-prompt-templates`, `--no-themes`, `--no-context-files`, `--no-mcp` (`dist/cli/args.js:156-197`; applied at `dist/main.js:630-641`).

## Route evaluation

- (a) per-file symlinks into a private agent dir: **unsafe** for concurrent writers, including ordinary sessions.
- (b) supported auth-path relocation independent of the agent dir: **does not exist** for the CLI/TUI/RPC in 1.4.0.
- (b′) profile launched with `PI_CODING_AGENT_DIR` = canonical base dir, made private with public flags (`--session-dir`, `--no-*` plus explicit `-e`/`--skill`, model overrides via `--provider/--model/--thinking`): identical lock identity with ordinary sessions **by construction** — no aliases exist. Cost: no private `settings.json`; profile-session native writes (saved default model, `/settings`, `pi install`, project trust, `/mcp` edits) land in the base files; base `mcp.json` servers load unless `--no-mcp`.
- (c) symlink the lock path too: unusable and unsupported.

## Upstream dependency for a private agent dir with shared auth

`dist/core/auth-storage.js:50` and `:91` (and bundled `chunk-N43LRJ4N.js`) must lock the canonical file: e.g. lock `canonicalizePath(this.authPath)` (from `dist/utils/paths.js`) or pass `realpath: true` after `ensureFileExists`. `McpOAuthCredentialStore` must derive its refresh-lock dir from the canonical `mcp-auth.json` parent. Until a Pi release ships that fix, a private-agent-dir profile with linked auth is reported as `blocked:native-lock-identity`, never as safe shared auth.
