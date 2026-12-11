# Share workflows across profiles

Put workflows you want available across specialties in the manifest's `base`.
Keep specialist skills in each profile's `add`. This uses existing hprof fields,
not a second policy engine or a new runtime configuration layer.

The [optional example](../examples/shared-workflows.json) is a complete v2
manifest template with placeholder paths. hprof does **not** load it
automatically. Its skill names are illustrative, not required installations or
product defaults. It leaves Claude's tool approval prompts enabled.

## Shared skills and explicit exceptions

Every profile resolves `(base ∪ add) − exclude`; exclusions win. In the example:

- `default` gets `research` and `planning`.
- `reviewer` also gets the specialist `review` skill.
- `focused-review` explicitly excludes `planning`, retaining `research` and `review`.

New profiles inherit `base` without copying its skill list. To keep a workflow in
every profile, leave it out of their exclusions. Excluding a shared workflow is a
supported choice, not a generic configuration error; hprof does not enforce a
particular person's baseline. An organization or person can audit a stronger
local policy separately.

Replace the example's paths with absolute paths to your own state directory and
existing canonical skill bundles. The example assumes an approved directory
containing `research/`, `planning/`, and `review/`, each with a valid `SKILL.md`.
Use the actual source owner and origin; do not relabel installer-managed skills
as user-owned. Separate installed bundles can instead have individual sources
and bindings with `"path": "."`. Sources must not overlap. See the
[manifest contract](manifest.md#fields) for the exact rules.

For workflows such as Research Orchestrator or Wayfinder, select your existing
canonical bundles and any supporting skills the process calls for. hprof does
not install these tools, infer skill dependencies, or copy their files. Making a
process available does not run it, authorize delegation or publishing, or replace
its human decision points.

## Skills, external tools, and MCP are different

A skill teaches the harness how to use a workflow. The executable, its credentials,
and its runtime prerequisites remain separate. hprof inherits the invoking
process's `PATH`; selecting a skill does not install a CLI or prove that its
provider is authenticated. Test the external CLI's help independently, or use its
documented interpreter entry point if its launcher is unavailable. Keep secrets
out of manifests; explicit environment grants contain names, not secret values.

MCP is a separate selection under `mcp.base` and profile `mcp.add`/`mcp.exclude`.
Do not import an entire ambient MCP configuration merely to make one workflow
available. A CLI-based workflow can work without MCP. In particular, selecting
MCP servers currently blocks hprof's OMP adapter; see the
[adapter limitations](adapters.md). The example selects no MCP servers.

Skills are context curation, not an OS sandbox or a permission boundary. Native
managed policy and the harness's own tool availability still apply.

## Claude permissions are a separate opt-in

By default, hprof does not add `--dangerously-skip-permissions`. The example
explicitly retains that default:

```json
{ "native": { "claude": { "dangerouslySkipPermissions": false } } }
```

For trusted work, a user may explicitly change this value to `true` in their own
v2 manifest through the normal configuration preview/apply flow. It skips native
tool approval prompts; it does not override mandatory managed policy or change
native sign-in. This is not required to use shared skills or external CLIs.

The shared value applies to future Claude profile launches. A profile can override
it at `profiles.<id>.native.claude.dangerouslySkipPermissions`, including `false`.
Pi, Codex, ordinary Claude sessions, and already-running sessions are unaffected.
For a single launch instead of a saved default:

```sh
hprof reviewer claude --dangerously-skip-permissions
```

See [Claude permission defaults](../README.md#claude-permission-defaults).

## Adopt and verify without replacing personal configuration

For an existing installation, use the registered manifest selected by
`~/.config/hprof/default.json` (or `HPROF_CONFIG`), retaining any local bindings.
Copy that manifest to a separate proposal. Merge only the desired sources,
bindings, and base entries; preserve unrelated base skills, profiles, exclusions,
models, targets, identity, MCP selections, and native preferences. **Do not replace
an existing manifest with the example.**

For a new installation, `hprof init <manifest> <absolute-state-root> . --shared`
creates the initial manifest. Then adapt the example into a complete proposal.
Paths do not expand `~` or environment variables. Keep the state root disjoint
from skill sources. Pi's SDK host additionally needs its installed package and
Node paths; other harnesses need their installed binaries and native identity.
The example does not install or authenticate any of them.

Review the complete proposal, including target readiness and registration:

```sh
hprof configure /absolute/profiles.json --proposal /absolute/profiles.proposed.json --json
# After reviewing the current preview:
hprof configure /absolute/profiles.json --proposal /absolute/profiles.proposed.json \
  --apply --expect '<previewId>' --json
hprof validate /absolute/profiles.json --json
hprof resolve /absolute/profiles.json reviewer --json
hprof plan /absolute/profiles.json reviewer claude degraded --json
```

For portable manifests, include the configured `--bindings <machine.local.json>`.
Check every profile you intend to share with, not just `reviewer`. Verify selected
skill IDs and canonical paths, plus `launch.args` when reviewing Claude permission
flags. A successful plan checks configuration, not provider login or a live model
request. An explicit profile `agents` map can restrict harness availability;
omitting it retains the configured supported harnesses.

Stop affected profile sessions before applying resource changes. Do not remove a
live view lock to force an edit; use supported recovery only for an exited owner.
After applying, start a fresh session. Skill discovery and selection changes do
not reconfigure running sessions.
