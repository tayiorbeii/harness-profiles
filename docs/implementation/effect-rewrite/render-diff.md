# Phase 13: read-only native render and semantic diff (Hermes profiles, Orca bots)

`hprof render <manifest> <profile> <hermes|orca> [degraded|describe] --target <existing dir> [--runtime <path>] [--bot-runtime claude|omp|hermes] [--host <name>] [--diff] [--json]`

The command is stateless and read-only (E20, A8). It reports explicit context: the host (hostname,
platform, arch), the target path, the runtime path/version and the evidence source. It then renders
the desired native fragment for the profile's grants and a semantic diff against the target's
current configuration. It never:
- writes native files or creates hprof state;
- runs a native binary, evaluates helpers or `${VAR}` references, or connects to MCP;
- reads `.env`, persona (`SOUL.md`) or memory files;
- restarts or reloads anything.

`strict` is refused (`RENDER_STRICT_UNSUPPORTED`): both targets always load native skills that
hprof does not control. The output states that a different configured file says nothing about what
a running gateway or bot has loaded.

Code: `src/native/hermes/render-common.ts`, `src/native/hermes/render.ts`,
`src/native/orca/render.ts`, `src/cli/render.ts`. Tests: `test/effect/native/hermes-render.test.ts`,
`test/effect/native/orca-render.test.ts`; fixtures `test/fixtures/render/world.ts`.

## Hermes

Qualified against the **locally installed Hermes Agent 0.17.0** (`~/.hermes/hermes-agent`, git
`v2026.4.16-8495-g5de8a8fbe`), by reading its source only. an external contributor's Hermes 0.23.3 notes are prior
external evidence, not local receipts, and they differ: this version has no `skills.create_dir` and
no project/cwd skill scan.

| Native fact (0.17.0) | Source |
|---|---|
| Profile = HERMES_HOME dir (`~/.hermes`, `~/.hermes/profiles/<name>`); `config.yaml` and `skills/` inside | `hermes_constants.py:663-674`, `hermes_cli/profiles.py:244-336` |
| `skills.external_dirs`: string or list; `~` and `${VAR}` expanded; relative to HERMES_HOME; must exist; the local skills dir is skipped | `agent/skill_utils.py:416-496` |
| A single skill folder is a valid entry (the walk yields its root `SKILL.md`); `.hub`, `.archive` and support dirs are excluded | `agent/skill_utils.py:27-50, 696-722` |
| Local `skills/` is scanned first, then external dirs in order; the first name wins | `tools/skills_tool.py:603-650` |
| `skills.disabled` and `skills.platform_disabled.<platform>` hide by name | `agent/skill_utils.py:353-388` |
| Curator eligibility is name-based (agent-created = not bundled or hub) | `tools/skill_usage.py:415-440` |
| `hermes --version` is **not** read-only: it writes `.update_check` and logs into HERMES_HOME and runs a git update check | `hermes_cli/banner.py:295-360` (`.update_check`/`logs` observed in a disposable HERMES_HOME) |

What the render produces:
- **Fragment:** `skills.external_dirs` lists one canonical absolute skill folder per grant. The
  export is independent: no hprof state paths are used (Option A).
- **Per grant:** whether it is mounted now, and its effect after applying the fragment: `listed`,
  `shadowed-by-local`, `disabled` or `disabled-on-platform`.
- **Diff:** add, remove and keep for each `external_dirs` entry, classified as single-skill,
  store, missing, env-reference or local.
- **Negative controls:** a whole-store mount is reported as an A1 violation, and `${VAR}` entries
  as unknown exposure.
- **Not strict, with reasons:** local, bundled, hub and agent skills always load, and `disabled` is
  not an allowlist.
- **Curator:** its effect on external mounts is not established, so pinning is advised.

Redaction: only `skills.external_dirs`, `disabled` and `platform_disabled` values are shown. Other
`skills.*` keys show booleans and numbers only. Other top-level keys appear by name only. The
version comes from `pyproject.toml` package metadata, never by running `hermes`.

**Real native cross-check** (installed Hermes discovery code). The test runs Hermes' own
`tools.skills_tool._find_all_skills` against a disposable **copy** of the fixture profile, with a
temp HOME and `PYTHONDONTWRITEBYTECODE=1`. Nothing was written to the install (its `.git/FETCH_HEAD`
and the pre-existing `.install_method` are dated 2026-06-25).
- The current config's whole-store mount really exposes `s1` and `s2`.
- After the test applies the rendered fragment, every predicted effect matches Hermes:
  - `listed` grants appear with their canonical description;
  - the `shadowed-by-local` grant appears with the local copy's description;
  - the `disabled` grant is absent;
  - `local-only` stays;
  - `.archive` content never appears.

## Orca

No Orca install exists on this machine (`~/.orca` holds only `agent-hooks`; no app or binary). All
Orca link semantics are **prior external observations** (an external contributor, Orca 1.4.271, Linux) and are
labelled that way in the output:
- the bot `skills/` scanner loads real folders and ignores symlinks;
- direct links in `.claude/skills/<name>` (Claude runtime) or `.agents/skills/<name>` (OMP runtime)
  load the whole bundle;
- `SOUL.md` is rewritten by rename, so it is never linked or read;
- bot records do not choose a Hermes profile.

The bot runtime must be given explicitly (`RENDER_RUNTIME_UNKNOWN` otherwise). A `hermes`-runtime
bot gets no fragment and an explicit unknown profile binding. Custom executable/argv support is
reported unknown.

What the render produces:
- **Fragment:** the symlinks an operator may create, pointing to canonical folders (independent
  export).
- **Diff:** create, correct, retarget, `blocked` (a real folder or file already occupies the name;
  never replaced or copied) and ungranted entries.
- **Scanned real folders:** reported as loading regardless of grants; a scanned real folder with a
  granted name is reported as a possible shadow.

## Verification

- Public CLI tests over fixtures cover rendering, grant effects, the diff and negative controls.
  Redaction is checked against planted secrets in `config.yaml`, `.env`, `SOUL.md` and memory, and
  the test confirms those secrets really are in the raw sources.
- Determinism: two runs give identical output, and byte, listing and link snapshots of the target,
  sources and store are unchanged. No state root is created.
- Refusals: `RENDER_TARGET_NOT_ABSOLUTE`, `_MISSING`, `_UNRECOGNIZED`, `_CONFIG_INVALID` (no
  contents echoed), `RENDER_WRONG_HOST` (with a matching `--host` as the positive control),
  `RENDER_STRICT_UNSUPPORTED` (with `describe` as the positive control), `RENDER_UNREPRESENTABLE`
  (a grant inside the profile's local `skills/`, or a canonical path containing `$`), and
  `RENDER_RUNTIME_UNKNOWN`.
- Mutation checks: removing the whole-store negative control, leaking string `skills.*` values, or
  removing the strict refusal or the host check each fails at least one test.

## Local bindings (E22)

With `--bindings <file>` (or `HPROF_BINDINGS`), a portable grant manifest resolves its
machine-local paths at load. `render` then uses the bound canonical skill paths in the fragment,
and adds `bindings` (file, host label, how it was selected), `pathOrigins` (JSON pointer →
`manifest` or `bindings:<file>#<host>`) and `targetHostCheck` to its JSON, plus one text line.
The bindings host label (which binding set resolved the paths) and the independent `--host`
target-machine check are reported separately and are never equated. Without bindings the output
has no binding fields (tested).

## Limits

- The Hermes semantics are bounded to 0.17.0 source. Other versions are reported as `unqualified`.
- MCP selections are not rendered for Hermes or Orca in this slice, and the targets' MCP config is
  not inspected.
- `platform_disabled` is reported per messaging platform. The CLI discovery context has none.
- Orca behaviour is unverified locally.
- `--host` checks the machine hprof runs on; remote targets are not supported.
