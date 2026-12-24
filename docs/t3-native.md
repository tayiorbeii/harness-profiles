# Native Claude and Codex profiles in T3 Code

Use `hprof t3-native` to add a v2 profile's hooks, skills, and MCP servers to an existing T3 Code provider instance. This works with the harness's ordinary API endpoint or a compatible gateway such as CLIProxyAPI. T3 launches its native Claude or Codex driver with the instance's existing binary, home and environment. The profile export is additive, so native settings, managed policy and T3's per-thread tool controls still apply.

## Claude

```sh
hprof t3-native profiles.json dev claude --json
hprof t3-native profiles.json dev claude --apply --expect PREVIEW_ID --json
```

Copy the applied result's `launchArgs` value into the Claude instance's **Launch arguments**, keeping any unrelated arguments. It points to an hprof-owned local plugin with the selected skill links, hooks, and namespaced MCP servers. T3's **CLAUDE_CONFIG_DIR path** and its existing gateway and credential settings continue to select the account. Keep Claude's normal setting sources enabled so its native settings load. If the row already has an hprof plugin argument, replace the older path. If it already appends instructions from a file, combine those instructions with the profile prompt before using a single `--append-system-prompt-file` argument.

Start a new session to pick up the arguments. After changing profile grants, preview and apply again, then replace the generation path in the row. If preparation was interrupted, use `hprof t3-native profiles.json dev claude --recover` before reapplying.

## Codex

```sh
hprof t3-native profiles.json dev codex --json
```

Review `overrideKeys` and copy `launchArgs` into the Codex instance's **Launch arguments**. T3 passes them to `codex app-server`. If the instance sets `T3CODE_CODEX_LAUNCH_ARGS`, that value takes precedence over the field. Keep the configured **CODEX_HOME path** and any **Shadow home path**. The instance's existing model provider, endpoint and credential settings select its account.

Each Codex override takes precedence for its key. If the native configuration or existing arguments use a listed key, review and merge the values before replacing it. In particular, each `hooks.<Event>` value replaces that event's array, so retain any existing commands for the same event. Keep MCP server names distinct from native and T3 registrations. Codex receives the selected skills as canonical file references in `developer_instructions`. Ambient native discovery and T3's thread settings still apply.

Start a new provider session after changing the arguments. Review new or changed hooks using Codex's native hook review. If the T3 build has no hook review control, open native Codex with the same effective home and hook arguments and use `/hooks`. Approvals belong to that Codex home and the reviewed hook definitions.

## Configuration boundaries

If command hooks are selected, bind the same native executable in the manifest as the one T3 runs, so hprof can report its version. Any version is accepted; `hookNote` appears when the version is older than hprof has tested or cannot be read. See [hook support](adapters.md#profile-hooks). `requiredMcpEnv` lists the names referenced by the selected MCP definitions. Their values come from the provider process. Keep gateway credentials and upstream account routing in the existing T3, harness and proxy configuration, and use T3's secret references where available. The export does not inspect or write those configurations.
