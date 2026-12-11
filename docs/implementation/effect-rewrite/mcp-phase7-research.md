# Phase 7 MCP native conformance: Claude Code and Codex (research only)

This is research evidence, not product code. Receipts: [mcp-phase7-probe.json](mcp-phase7-probe.json)
(`probes/mcp/claude-mcp-probe.mjs`, `probes/mcp/codex-mcp-probe.mjs`). Every run used a disposable
HOME and `CLAUDE_CONFIG_DIR`/`CODEX_HOME`, synthetic config files, and marker-file stdio fixtures
(`test/fixtures/mcp/fixture-server.mjs`). Each provider key was fake and pointed at a closed
localhost port, so there was no sign-in, no keychain credential read and no real model request.
"Spawned" means the fixture wrote its start marker. darwin arm64, 2026-12-02.

## Claude Code

Installed: `~/.local/bin/claude` → 2.1.333 (PATH-first), `~/.bun/bin/claude` → 2.1.74,
nvm `~/.nvm/versions/node/v20.10.0/bin/claude` → 2.1.178. Help text: `claude --help` (2.1.333)
`--mcp-config <configs...>` "Load MCP servers from JSON files or strings (space-separated)",
`--strict-mcp-config` "Only use MCP servers from --mcp-config, ignoring all other MCP
configurations".

Fixtures: a user server in `$CLAUDE_CONFIG_DIR/.claude.json` `mcpServers`, a local server in
`projects[cwd].mcpServers`, an approved project `.mcp.json` server
(`enableAllProjectMcpServers`), and a `--plugin-dir` plugin that bundles `.mcp.json`. The selected
server is in its own file. Observation: the `system/init` stream-json event (`mcp_servers`, `tools`)
plus markers.

| flags | 2.1.333 | 2.1.178 | 2.1.74 |
|---|---|---|---|
| none | user, local, project | same | same |
| `--plugin-dir` (control) | + plugin | + plugin | + plugin |
| `--mcp-config=<f>` | user, local, project **+ selected** (additive) | same | same |
| `--mcp-config=<f> --strict-mcp-config` | **selected only** | selected only | selected only |
| strict + `--plugin-dir` | selected only (plugin MCP suppressed) | same | same |
| strict + `{"mcpServers":{}}` | none | none | none |
| `--strict-mcp-config` alone | none | none | none |
| strict, inline JSON string | selected only | same | same |
| `--bare --mcp-config=<f>` | selected only | selected only | `--bare` unknown option |
| `--setting-sources '' --mcp-config=<f>` | selected only | same | same |

Strict selected-MCP launch flag: **`--strict-mcp-config --mcp-config=<generated file>`**, on all
three installed versions.

Gotcha: `--mcp-config` is variadic. The space form `--mcp-config <f> <prompt>` treats the prompt as
another config path ("MCP config file not found: <cwd>/probe"). Render `--mcp-config=<file>`, or end
the list with another option or `--`.

Not verified: claude.ai account connectors (need sign-in) and managed `managed-mcp.json` (no
`/Library/Application Support/ClaudeCode` exists here). Both stay "unverified" for strict mode.
`--bare` also changes auth (API key/apiKeyHelper only, no keychain or OAuth), so it is not a
substitute for strict mode when the profile must reuse the user's sign-in.

## Codex CLI

Installed: `~/.bun/bin/codex` → `@openai/codex` 0.171.0 (native darwin-arm64 binary). Help text:
`codex exec --help` has `--ignore-user-config` "Do not load `$CODEX_HOME/config.toml`; auth still
uses `CODEX_HOME`", `-p, --profile` "Layer `$CODEX_HOME/<name>.config.toml` on top of the base user
config" and `-c key=value` overrides. The root (interactive) command, `codex resume` and
`codex mcp list` reject `--ignore-user-config` ("unexpected argument").

Fixtures: a user server in `$CODEX_HOME/config.toml` (which also trusts the project), a project
server in `<project>/.codex/config.toml`, and a profile server in `$CODEX_HOME/work.config.toml`.
The selected server is added via `-c mcp_servers.selected={command=…, args=[…]}`. Observation:
markers from `codex exec --json --ephemeral`.

| flags (`codex exec`) | spawned |
|---|---|
| none | user, project |
| `-c mcp_servers.selected=…` | user, project **+ selected** (additive) |
| `-p work` | user, project + profile |
| `-c mcp_servers={}` + selected | user, project, selected (`{}` does not clear the table) |
| `-c mcp_servers.userleak.enabled=false` + selected | project, selected (per-name only) |
| `--ignore-user-config` + provider overlay | **none** (project skipped: trust lived in user config; Codex warns) |
| `--ignore-user-config` + provider + selected | **selected only** |

`codex mcp list --json` lists the same additive union (`projectleak`, `selected`, `userleak`).

Strict selected-MCP route at 0.171.0:
- **Non-interactive:** `codex exec --ignore-user-config -c mcp_servers.<name>={…}` (plus the model
  and provider overlays the profile needs, since user config is gone). Auth still comes from
  `CODEX_HOME`. Project `.codex/config.toml` MCP loads only for trusted projects. With the user
  config ignored there is no trust entry, so it was skipped here. A run with `--trust` (which
  persists trust) was not tested.
- **Interactive:** there is no ignore flag, and overlays only add or disable by known name. A strict
  interactive launch needs a private `CODEX_HOME` with a generated `config.toml`. That raises the
  Codex auth-sharing question (file vs keyring `CODEX_HOME/auth.json`), which belongs to the native
  identity work. Disabling known names (`-c mcp_servers.<n>.enabled=false`) is not strict, because
  unknown or new user servers would still start.

Not verified: system/managed config (`/etc/codex` absent here), plugin-provided MCP servers, and
whether `--ignore-user-config` also drops plugin MCP.
