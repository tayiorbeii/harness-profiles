# Phase 7 native identity: Claude Code and Codex (research + capability matrix proposal)

Research only; no product code. darwin arm64, 2026-12-02.

**How the probes ran.** Every probe used disposable HOME, config and project dirs with synthetic files and fake keys. A local capture endpoint recorded what each CLI would have sent (model, auth header, instruction text) and answered HTTP 400. There was no sign-in, no real model request, and the real `~/.claude`, `~/.codex` and macOS Keychain were never read. Claude's Keychain lookups went to a fake `security` executable first on PATH, which logs the service name and answers "item not found" (exit 44).

**Receipts:**
- [native-identity-claude-probe.json](native-identity-claude-probe.json), from `node probes/native-context/claude-identity-probe.mjs <bins…>`.
- [native-identity-codex-probe.json](native-identity-codex-probe.json), from `node probes/native-context/codex-identity-probe.mjs`.
- MCP strictness is the MCP worker's [mcp-phase7-research.md](mcp-phase7-research.md) and is not repeated here.

## Claude Code (2.1.333 `~/.local/bin`, 2.1.178 nvm, 2.1.74 `~/.bun`)

### Where identity lives

**Config dir.** `o8()` = `(CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")).normalize("NFC")`. It is lexical, with no realpath (2.1.74 `cli.js:9`).

**macOS Keychain service name** (2.1.74 `cli.js:2652`):

```
`Claude Code${OAUTH_FILE_SUFFIX}${suffix}${!process.env.CLAUDE_CONFIG_DIR ? "" : "-" + sha256(o8()).hex.slice(0, 8)}`
```

`OAUTH_FILE_SUFFIX` is `""` in production; `suffix` is `"-credentials"` for OAuth. The account is `$USER`.

**Observed with the fake `security` CLI on all three versions:**

| `CLAUDE_CONFIG_DIR` | Keychain service names Claude asked for |
| --- | --- |
| unset | `Claude Code-credentials` (2.1.178+ also `Claude Code`) |
| set to `$HOME/.claude`, the same directory | `Claude Code-credentials-126b3ac2` (+ `Claude Code-126b3ac2`) |
| a private dir | `Claude Code-credentials-ad08fd9e` |

So **merely setting `CLAUDE_CONFIG_DIR`, even to the default directory, selects a different Keychain item.**

**Other credential paths:**
- The plaintext fallback is `<o8()>/.credentials.json` (`cli.js:2679`), written whole-file with mode 0600.
- The OAuth refresh lock is `proper-lockfile.lock(o8())` (`cli.js:6946`). It is keyed by the same config dir, so it is shared exactly when the dir string is shared.
- Docs agree: `claude-auth-md:217-231`, "keys the macOS Keychain entry to that directory too".

### Curation without touching the root (observed, all three versions)

Flags: `--setting-sources '' --settings <gen.json> --plugin-dir <gen plugin> --strict-mcp-config --mcp-config=<gen.json>`.
- The request model came from the generated settings `model`.
- The Keychain item stayed `Claude Code-credentials`, i.e. the ordinary identity.
- Excluded from the request and from init: user and project `CLAUDE.md`, user and project skills, user agents and user commands.
- Included: the selected plugin skill (`hprof-profile:selected`).
- `--safe-mode` (2.1.178+) and `--disable-slash-commands` (2.1.178+) also removed the selected skill, so neither is usable.
- `--append-system-prompt` is unaffected.
- The ordinary run (no flags) loaded every marker, which is the positive control.

### Proposed Claude strategy: `shared-native-root`

- **Keep the root as ordinary sessions have it.** Never set `CLAUDE_CONFIG_DIR` unless the ordinary environment sets it, and then pass the identical string. hprof records which case applies as the base binding.
- **Curate per invocation** with the flags above. Skills are delivered as a generated plugin dir (namespaced `hprof-profile:<id>`), or kept as the existing reference text.
- **Model preference:** snapshot the allowlisted base key `model` (from `<root>/settings.json`) into the generated `--settings`, with profile overrides winning.

**Degraded or limited (state explicitly):**
1. With `--setting-sources ''`, ALL user/project/local settings are dropped, including identity-bearing keys: `apiKeyHelper`, `env` (e.g. `ANTHROPIC_*`), `awsAuthRefresh`/`awsCredentialExport`, `forceLoginMethod`, `otelHeadersHelper`. hprof must inspect the base settings for these key names (never values). If any are present, report `blocked:claude-identity-in-user-settings` unless the profile opts into `--setting-sources user` (then user skills, CLAUDE.md and agents load, which is selection-degraded).
2. Native state is shared, not private: history, projects, todos, `.claude.json` and session transcripts stay under the base root.
3. Built-in bundled skills and Claude's own built-in plugins (`cc-plugin-*`) remain.
4. Not verified: marketplace-installed plugins (`enabledPlugins`), claude.ai connectors, managed policy settings (always apply), and `--resume`.
5. Refresh/lock behaviour is source-verified only on 2.1.74. The Keychain naming was observed identical on 2.1.178/2.1.333; their compiled code was not inspected.

**Isolated alternative:** a private `CLAUDE_CONFIG_DIR` gives a fresh identity (a hashed Keychain item, observed). It is a valid `isolated` policy and never a default.

## Codex (`@openai/codex` 0.171.0, `~/.bun/bin/codex`)

### Where identity lives (source at tag `rust-v0.171.0`, `codex-rs/`)

**Store mode** (`config/src/types.rs:136-149`): `cli_auth_credentials_store` is `file` (default), `keyring`, `auto` or `ephemeral`. It is read from config.toml and can be enforced by admin requirements (developers.openai.com/codex/auth, "Credential storage").

**File store:** `$CODEX_HOME/auth.json` (`login/src/auth/storage.rs:167-169`).
- `save` resolves a symlink chain to its target and atomically replaces the target, so links are retained (`storage.rs:274-295`, `storage_file.rs:1-32`).
- `delete` is `remove_file(<home>/auth.json)` (`storage.rs:171-178`). On a link this **unlinks only the reference**.

**Locks:**
- Read/modify/write lock: `<home>/auth.lock`, per home and not symlink-resolved (`storage.rs:194-212`).
- Commit lock: `<resolved target>.json.lock`, resolved through symlinks so linked homes share it (`storage_commit.rs:29-43`, comment: "resolvable chains must share the target's commit lock").
- Token refresh persists through `compare_and_save` under that commit lock (`manager.rs:1760-1803`). A stale concurrent refresh therefore fails ("Credentials changed before refresh commit") instead of overwriting.

**Keyring:** service `"Codex Auth"`, account `cli|sha256(canonicalize(CODEX_HOME))[0:16]` (`storage.rs:307-321`). A different `CODEX_HOME` means a different entry, so keyring/auto identity cannot be shared across homes.

### Observed (synthetic API-key `auth.json`, `file` store)

| Run | Auth header sent | Model | Instructions loaded |
| --- | --- | --- | --- |
| `CODEX_HOME=base` | base fake key | base config | base `AGENTS.md`, base `CODEX_HOME/skills`, `$HOME/.agents/skills`, project `AGENTS.md`/skills |
| private `CODEX_HOME` with `auth.json` → symlink to base, generated `config.toml` | **base fake key** | profile | profile `developer_instructions`, `$HOME/.agents/skills`, project `AGENTS.md`/skills; base `AGENTS.md`/skills not loaded |
| private `CODEX_HOME` without `auth.json` | none (`login status`: "Not logged in") | profile | same as above |
| `exec --ignore-user-config` on base, provider/model `-c` overlays | base fake key | overlay | base `AGENTS.md` and base skills **still load** (only `config.toml` is ignored) |

After the runs, base `auth.json` was unchanged and the private link was retained.

### Proposed Codex strategy: `private-home-file-link` (file store only)

- **Private `CODEX_HOME`** containing:
  - a generated `config.toml`: allowlisted base keys (`model`, `model_provider`, `model_reasoning_effort`, and the referenced `[model_providers.<id>]` table, which can carry env-key names but no secrets), plus explicit `cli_auth_credentials_store = "file"`, profile overrides, and the selected MCP servers;
  - a per-file `auth.json` → base `auth.json` reference.
- **Supported only when the base store is `file`.** hprof reads the base `cli_auth_credentials_store` (key name only; missing means `file`) and checks for an admin requirement.
  - `keyring` → `blocked:codex-keyring-per-home`.
  - `auto` → blocked, because the keyring may hold the identity and `auth.json` is only a fallback.
  - The other route for those cases is isolated.
- **Missing base `auth.json`** → `missing`, refused, and never created.

**Degraded or limited:**
1. **Logout from a profile unlinks its reference only.** A later profile login writes a private regular `auth.json`, so the identity silently diverges. hprof must detect "reference replaced by a regular file" and surface it, never repair it.
2. A login/logout started from a profile replaces the shared base document atomically, so it affects every sharer.
3. Lock safety is source-level. The commit lock is shared through the link and refresh is compare-and-save, but the outer `auth.lock` is per home. No concurrent-refresh execution test was run, since it needs ChatGPT tokens.
4. Skill selection stays degraded: `$HOME/.agents/skills`, repo `.agents/skills`, `/etc/codex/skills` and the bundled system skills still load. `[[skills.config]] enabled=false` is a denylist by path/name, not an allowlist.
5. `exec --ignore-user-config` on the base home keeps auth but also keeps base `AGENTS.md`/skills, so it does not replace the private-home route. It is acceptable only for a non-interactive MCP-strict run with selection degraded.

## Capability matrix proposal (versioned)

| Adapter @ version | Identity `shared` strategy | Status | Model prefs | Skills | MCP (MCP worker) |
| --- | --- | --- | --- | --- | --- |
| Pi 1.4.0 | `sdk-host` (implemented) | supported; MCP OAuth private | snapshot of 3 allowlisted keys | strict | strict via host |
| Claude 2.1.74 / 2.1.178 / 2.1.333 | `shared-native-root`: no `CLAUDE_CONFIG_DIR` change plus `--setting-sources '' --settings --plugin-dir --strict-mcp-config` | supported-with-limits; blocked if identity keys are in user settings; native state shared | snapshot of `model` into generated settings | degraded-plus: ambient user/project skills observed suppressed, built-ins remain, unverified sources listed | strict (`--strict-mcp-config --mcp-config=`) |
| Claude (any) `isolated` | private `CLAUDE_CONFIG_DIR` | supported (fresh identity) | profile only | same flags | strict |
| Codex 0.171.0, base store `file` | `private-home-file-link` | supported-with-limits (logout divergence surfaced; lock safety source-level) | snapshot of allowlisted keys + provider table | degraded (HOME/repo/system skills) | strict via private `config.toml` |
| Codex 0.171.0, base store `keyring`/`auto`/admin-enforced | — | `blocked:codex-keyring-per-home`; isolated only | — | — | — |
| Antigravity `agy` 1.5.20 | — | unsupported (unchanged). `--help` shows session-only `--settings`, `--add-dir`, `--disable-slash-commands`; no root or skill-allowlist contract probed | — | — | — |
| Hermes 0.17.0 | — | unsupported (unchanged). `--help` shows `--skills` ("preload", not an allowlist), `--ignore-user-config` (credentials in `.env` still load), `--safe-mode` (disables everything) | — | — | — |
| OMP | — | unsupported (unchanged); binary not installed | — | — | — |

Version policy: each strategy is pinned to the probed versions. Other versions report `blocked:<adapter>-version-unverified` until re-probed with these scripts.
