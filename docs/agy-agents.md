# Antigravity CLI native agent export

`scripts/agy-agents.ts` maps existing harness profiles to Antigravity custom agents. It does not implement the unsupported hprof Antigravity launch adapter.

## Apply and refresh

From this checkout, with dependencies installed:

```sh
bun scripts/agy-agents.ts --all --dry-run
bun scripts/agy-agents.ts --all
agy --agent ui-expert
agy --agent systems-architect
```

The script reads the registered manifest (`$HPROF_CONFIG` or `~/.config/hprof/default.json`) and calls `hprof resolve` from this checkout for every selected profile. `$HPROF_BINDINGS` is honored by resolution. `--manifest <file>` selects an unregistered manifest; `--agents-dir <dir>` changes the export destination. `HPROF_BIN` optionally selects an installed hprof executable instead of the source CLI.

Use `--profile <name>` (repeatable) instead of `--all` to update a subset. Agent names match profile keys; aliases are not separately exported. `/agents` selects these agents interactively; `agy agents` lists discovered names. No agent session is started by the export.

Each `~/.gemini/config/agents/<profile>.md` contains:

- The profile's name and purpose.
- `mainAgent: true` and `subagent: false`: selectable by the user, without advertising new delegation targets.
- `tools: [read_file, edit_file, write_file, run_command, manage_task, search_web]`. Without `tools`, Antigravity gives a custom agent only a small read-only default set (no shell, edit or write). This is the list agy's own migration guide writes for an agent with all tools. Native-only extras of the default agent (such as subagent, workflow and question tools) are not listed, because one name missing from agy's tool registry stops the agent from starting.
- Native `skills` entries referencing exactly the profile's resolved canonical directories, including inherited base skills and exclusions.
- A checksum footer identifying an unchanged generated file.

No skills, credentials, model configuration, permission settings, plugins, or native discovery manifests are copied or modified. Native settings for those resources remain in effect. Profile cwd, harness-specific extensions/settings, and aliases are not translated.

## Hooks

Antigravity agents have no hook field, but the CLI loads `.agents/hooks.json` from every workspace folder, including folders added with `--add-dir`. For a profile with Antigravity hook grants, the exporter writes `<hooks-dir>/<profile>/.agents/hooks.json` and prints the command that loads it:

```sh
agy --agent ui-expert --add-dir ~/.gemini/config/hprof-hooks/ui-expert
```

- The hooks run only when `--add-dir` is given. The T3 shim adds it for you and stops if the file is missing.
- On Windows, hook commands are written for `cmd.exe`. The T3 shim still needs a POSIX host.
- `--hooks-dir <dir>` changes the location. The default is `hprof-hooks` next to the agents directory.
- The hook folder becomes a workspace folder, so the agent can see and edit it. Re-running the exporter refuses a changed file instead of overwriting it.
- When a profile no longer has hook grants, the exporter empties its file so that a kept `--add-dir` runs nothing.
- Only the selected executable's path is stored. Local bindings from `$HPROF_BINDINGS` are applied.

Checked with agy **1.6.3** on macOS arm64: `SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation` and `Stop` ran from an exported folder, a regular-expression matcher selected `run_command`, and a non-matching one did not run. `agy acp --add-dir` loaded hooks too.

## Scope and safe re-runs

This export is **not strict curation**: native ambient skills, rules, plugins, project instructions, and MCP servers can still be visible. The bridge refuses effective MCP grants before writes. Hooks already configured natively still run alongside the exported ones. The hprof manifest and its supported launch targets remain unchanged.

The entire selection is resolved and checked for collisions before any agent is written. Existing native folder agents, symlinks, unowned files, and locally modified generated files are refused. A checksum is an ownership/drift marker, not a security boundary. Byte-identical re-runs do not rewrite files. Changed agents are written to a temporary file and atomically renamed; a crash leaves either the old or new complete agent. A partially completed multi-profile run can be re-run. Same-user concurrent editors are not coordinated by a lock.

Removed profiles are not automatically deleted. Delete an unwanted generated agent explicitly; rerunning exports only the requested current profiles. Skill contents stay at their canonical paths, so edits there do not require copying; re-export when profile membership or purpose changes. Start a new native session after updating definitions; running-session reload is not claimed.

Antigravity's own skill preloading and customization budgets still apply. No model-facing context size or successful live skill execution is claimed by export validation.

## T3 Code provider rows

Prepare optional POSIX launch shims alongside the native agent export:

```sh
bun scripts/agy-agents.ts --all \
  --t3-bin-dir "$HOME/.local/state/hprof/integrations/t3-agy/bin" --dry-run
bun scripts/agy-agents.ts --all \
  --t3-bin-dir "$HOME/.local/state/hprof/integrations/t3-agy/bin"
```

`--agy-bin <absolute-file>` optionally pins the native executable (otherwise `agy` on PATH). Every shim is `<t3-bin-dir>/<profile>/agy`. The **`agy` basename matters**: T3 rejects custom Antigravity paths whose basename (or resolved basename) is neither `agy` nor `antigravity`. Version and `acp --help` probes pass through unchanged.

In T3 **Settings → Providers → Add provider**, select **Antigravity**, then set:

- Label: `hprof <profile> (agy)`.
- Instance ID: `antigravity_hprof_<profile_with_underscores>`.
- Binary path: the absolute `<t3-bin-dir>/<profile>/agy` path.
- Sign-in method: keep your intended native authentication method.

The exporter prepares files only; it never creates T3 rows or edits T3 settings. Register through T3's native UI and retain its actual instance IDs. Re-running the exporter refreshes shims without duplicating rows. Native authentication may need checking or sign-in; no credentials are copied to make a row appear ready.

T3 passes `acp --gemini-dir <private-root> --app-data-dir antigravity-acp`. For real ACP invocations, the shim adds a single canonical agent-file symlink under that root's `config/agents/`, refusing conflicting files, then appends `--agent <profile>`. The root is taken from the native argument (or `GEMINI_HOME`), not substituted with your ordinary home. T3's native auth, app-data path, environment, permissions, cwd, stdio and process lifetime stay intact. The shim uses `exec`, not an additional background agent. Nothing links or copies auth/session files.

This is a separate native Antigravity route, not the Pi/Claude Bridge adapter or an `hprof … antigravity` launch. Ambient native customizations remain available; no strict allowlist is claimed. Windows shims are not implemented.

On T3 **0.1.15-nightly.20261207.5864**, generated profile shims were registered through the native UI. A native refresh reported **agy 1.5.28 / Authenticated** and listed the profiles in the composer provider/model picker, leaving pre-existing provider configurations unchanged. No model turn was submitted. Any nonsecret machine-local registration receipt (such as `STATE_ROOT/integrations/t3-agy/registration.json`), generated shims, and runtime receipts stay outside Git.

## Evidence

Checked against installed Antigravity CLI **1.5.28** on macOS arm64:

- `agy plugin validate <disposable-export-root> --strict --json` accepted the generated agents (0 warnings/errors; generic-icon note only).
- After applying to the global directory, `agy agents` listed the exported profile names.
- A second application reported every exported agent unchanged.
- `bun test test/effect/cli/agy-agents.test.ts` covers resolved grants/exclusions, dry-run, refresh, idempotence, preflight collision/drift protection, symlink refusal, unsupported MCP selection, executable T3 shims, native probe passthrough, literal paths/argv, private-root agent links, and preservation of cwd/environment without auth writes.

These checks made no model request and did not establish a strict skill allowlist.

Tool grant, checked against Antigravity CLI **1.5.29** on macOS arm64 with `agy --agent <profile> -p` model turns:

- An agent exported without `tools` reported only `read_file`, `search_web`, `generate_image`, `manage_task`, `schedule` and `send_message`. It had no shell, so T3 reviewers on these rows could only read.
- With the exported `tools` list it reported `read_file`, `write_file`, `edit_file`, `run_command`, `manage_task` and `search_web`, and ran `git --version` through its shell.
- A list containing a name missing from agy's tool registry (`swarm`) failed with `unknown component: tool "swarm" not found in registry` and started no agent. `agy plugin validate --strict` does not check tool names.

Native contracts: [agent locations and frontmatter](https://antigravity.google/docs/subagents/?tab=cli), [agent selection](https://antigravity.google/docs/cli/commands/agents/), [customization discovery](https://antigravity.google/docs/customization-discovery/?tab=cli), and [skills and budgets](https://antigravity.google/docs/skills/?tab=cli).
