# Phase 7 wiring: Claude Code and Codex end to end (evidence)

Research and the capability matrix are in [native-identity-phase7.md](native-identity-phase7.md). This note covers the product wiring. darwin arm64, Claude Code 2.1.333 / 2.1.178 / 2.1.74, Codex 0.171.0.

## What v2 plans do now

- **Manifest v2 fragments:**
  - `native.claude` = `{identity?, configDir?}`
  - `native.codex` = `{identity?, codexHome?}`, at manifest and profile level; profile wins.
  - `settings.claude` = `{model?}`
  - `settings.codex` = `{model?, model_provider?, model_reasoning_effort?}`
  - All of these are v2 only; v1 files that use them are refused.
- **`planProfile`** calls `composeClaude` / `composeCodex`, as it already does for Pi.
  - `plan.nativeContext` is the Claude/Codex description.
  - `plan.launch` is the composed launch data, or `{refused}`.
  - `plan.generated` holds the Claude plugin manifest and `--mcp-config` document.
  - `plan.nativeLinks` is the Codex `auth.json` reference.
  - `plan.limitations` and `plan.mcp` carry the rendered strict MCP data (MCP worker renderers).
  - v1 plans are byte-identical; `capabilities` labels keep v0.1 parity.
- **Version gate:** `NativeVersion` runs `<executable> [...prefixArgs] --version` with PATH/TMPDIR and a throwaway HOME (removed afterwards), so a version read never touches native config. An unknown version gives `blocked:<agent>-version-unverified`; an untested one gives `blocked:<agent>-version-untested`.
- **Launch:** `NativeLaunch.rootValue`. A string sets the root variable; `null` removes it even if the invoking environment has it. Claude shared identity uses `null` unless ordinary sessions set `CLAUDE_CONFIG_DIR`, in which case the identical string is passed.
- **Views:**
  - Exactly one nested generated path is allowed: `.claude-plugin/plugin.json`. Without it the plugin, and every skill name, would be named after the 64-hex plan id and change on every apply.
  - Owned native links in the private root are recorded as `receipt.nativeEntries[relative] = {kind: "link", target}`, with the on-disk protocol unchanged. The apply journal gains an optional `nativeLinks` (old journals still decode).
  - The link is created inside the uninterruptible apply group.
  - Recovery undoes only links that journal created, and only while they still match.
  - A missing or replaced link is drift: apply and remove refuse, and recovery refuses.
  - An unowned file at the link path is never replaced (`VIEW_UNOWNED`). A changed target needs an explicit remove.

## Tests (all at this commit)

**`test/effect/native/claude-codex-native.test.ts`** runs real binaries through `hprof run` / `hprof remove`. It uses a disposable HOME, a fake `security` first on PATH, and a local 400 capture endpoint, so there is no real Keychain, `~/.claude`, `~/.codex`, sign-in or request.

Claude, each of 2.1.333 / 2.1.178 / 2.1.74:
- Keychain item requested = `Claude Code-credentials` (never a hashed item).
- The request model is the base `model` snapshot.
- The request carries the selected skill and no user/project CLAUDE.md or skills.
- Init lists `hprof-dev:alpha`.
- Base `settings.json` is unchanged after run and after remove.

Claude, other cases:
- An ordinary `CLAUDE_CONFIG_DIR` is reproduced, and the launch asks for the same hashed item as an ordinary session with that value.
- Identity-bearing user settings are refused before any view or spawn.

Codex:
- The owned link sends the base fake key, the profile model applies, the skill reference is present and base `AGENTS.md` is not loaded.
- Base bytes are unchanged; remove unlinks only.
- A link replaced by a private file: `run` is refused with `CODEX_AUTH_REFERENCE_REPLACED`, `remove` is refused as `VIEW_DRIFT`, and the file is preserved.
- A missing base `auth.json` is refused and nothing is created.

**`test/effect/views/native-links.test.ts`** covers:
- name validation
- apply / re-apply / remove
- replaced-by-file drift
- unowned pre-existing file
- changed link contract
- a failed commit recovered (link and nested manifest undone, target untouched)
- recovery refusing a link that native code replaced
- an unowned entry in the nested directory

**`test/effect/launch/root-value.test.ts`** checks that `null` removes the root variable even when it is inherited, and that a string or absent value behaves as specified.

**`test/effect/native/claude-codex-context.test.ts`** covers pure and inspection seams, including unverified/untested version gates.

**Mutation controls.** Each of these fails its end-to-end test:
1. ignoring `rootValue: null` (Keychain item becomes hashed);
2. never creating native links (Codex sends no key);
3. disallowing the nested plugin manifest (views refuse the generated file);
4. dropping `--setting-sources ''`;
5. ignoring a replaced reference;
6. disabling the store-mode gate.

Items 1–3 are new in this step; 4–6 come from the module checkpoint.

## Known limits (also in plan limitations)

- **Claude:**
  - Native state is shared.
  - Built-in skills and plugins remain, so selection is degraded.
  - Marketplace plugins, claude.ai connectors, managed policy and `--resume` are unverified.
  - Refresh locking is source-verified on 2.1.74 only.
- **Codex:**
  - File store only.
  - Concurrent refresh safety is source-level.
  - HOME/repo/system skills still load (degraded).
  - A trusted project's `.codex/config.toml` MCP servers still load.
- **Windows:** file symlinks for native links are not exercised.
