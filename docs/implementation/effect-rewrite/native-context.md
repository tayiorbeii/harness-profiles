# Pi native context (Stage B) — implementation evidence

Module: `src/native/pi/context.ts` (policy, inspection, plan section, launch contribution) and `src/native/pi/context-host.ts` (embedded source of the generated host). Scope: Pi 1.4.0, darwin. Stage A evidence and the route evaluation are in [native-context-stage-a.md](native-context-stage-a.md).

## Decision (coordinator, after Stage A and probes)

| `native.pi` policy | Route | Auth / models | Settings, sessions, trust, MCP auth | Status |
| --- | --- | --- | --- | --- |
| `identity: "shared"` (default) | `sdk-host` | base `auth.json`/`models.json` at `join(baseAgentDir, name)`: same lexical path and lock identity as ordinary sessions | private agent dir (`PI_CODING_AGENT_DIR` = profile private root) | default |
| `identity: "isolated"` | native `pi` | private (fresh identity) | private | opt-in |
| `route: "base-agent-dir"` | native `pi` on the base dir + curated flags | base | base (native writes land in base files); shared MCP OAuth | experimental opt-in |
| `route: "per-file-links"` | — | — | — | refused: `blocked:native-lock-identity` / `PI_LOCK_IDENTITY` |

## Public surface

- `PiContextPolicy` (Schema, manifest v2 `native.pi` fragment): `identity`, `route`, `baseAgentDir`, `package: {root, node}`, `providerModules: [{path, version?}]`. Profile fields override manifest fields; `route` on `isolated` is rejected.
- `resolvePiPolicy`, `selectPiBase` (pure). Base precedence: explicit binding (profile, then manifest) → `PI_CODING_AGENT_DIR` (resolved once at the edge, `~` expanded) → `~/.pi/agent`.
- `inspectPiContext` (Effect, `FileSystem`). Reads only: entry kinds of base `auth.json`/`models.json` (file/symlink/dangling/missing, never contents); the allowlisted `defaultProvider`/`defaultModel`/`defaultThinkingLevel`/`enabledModels` from base `settings.json`; Pi package `name`/`version`; provider-module `version`.
- `describePiContext` (pure) → `PiContextDescription`: paths, entry kind, sharing (`shared-canonical`/`private`), readiness (`ready`, `missing`, `private`, `blocked:<reason>`), preference values and provenance (`profile`/`base`/`unset`), runtime pin, limitations, `credentialContent: "not opened"`. Content changes and replace-by-rename do not change it, so rotation is not drift.
- `piLaunchContribution` (pure, `Result`) → `{executable, args, env, generated, settings, forwardable}`; `args` may contain `{generated: relative}` placeholders for generation paths. Anything not `ready` is refused with a typed `PiContextError` (`PI_BASE_AUTH_MISSING`, `PI_LOCK_IDENTITY`, `PI_VERSION_UNSUPPORTED`, `PI_PACKAGE_UNBOUND`, `PI_BASE_UNRESOLVED`, `PI_PROVIDER_MODULE`).

## Generated sdk-host (`<generation>/hprof-pi-host.mjs` + `hprof-pi-host.json`)

- Imports only the installed package's public `.` export (`dist/index.js`) by absolute path, and checks `package.json` `version` against the pinned set (`1.4.0`); otherwise exit 78.
- Refuses before importing Pi: off-allowlist flags, `@file` arguments and native subcommands (exit 2), and a missing base `auth.json` (exit 78). Never lets Pi's `ensureFileExists` create base `{}`.
- `ModelRuntime.create({authPath, modelsPath, modelsStorePath: <base>/models-store.json})`: ordinary Pi and shared SDK-host profiles read/write the same dynamically refreshed catalog through Pi's locked file store.
- Extension load errors (e.g. a broken provider or MCP module) are fatal startup errors (exit 1), as in Pi's CLI (`dist/main.js:652-659`). Found by the MCP worker; covered by a real-run test.
- Uses `SettingsManager.create(cwd, agentDir, {projectTrusted})` with trust read only from the private trust store. The SDK default is to trust the project.
- Sets `noExtensions`/`noSkills`/`noPromptTemplates`/`noThemes`/`noContextFiles`. Explicit `additionalSkillPaths` point at the generation's `skills/<id>`; `additionalExtensionPaths` hold declared provider modules plus the MCP worker's module; only the listed builtins (`codemode`, `tool-search`) load, never an inline MCP extension.
- Modes: interactive `InteractiveMode`, `runRpcMode`, `runPrintMode` (text/json), selected as in Pi's `resolveAppMode`. `--model/--provider/--thinking/--models/--tools/--exclude-tools/--name/--no-session/--offline/--verbose/--help/--version` follow Pi's semantics through the exported `parseArgs`/`resolveCliModel`/`resolveModelScopeWithDiagnostics`.
- Model preferences, including the enabled-model/favorites list: allowlisted base keys are snapshotted into the private `settings.json` at apply time; explicit profile `settings.pi` wins. The host resolves `enabledModels` into the same scoped-model list Pi uses for model cycling, selecting the configured default only when it is in that scope.

## Readiness limitations surfaced in the plan (sdk-host)

1. Shared identity: sign-in/logout/refresh through a profile change base `auth.json` for everyone.
2. MCP OAuth is private per profile (`<private>/mcp-auth.json`). Shared MCP OAuth is not available through Pi 1.4's public API (`createMcpExtension` `credentials` is typed as the unexported `McpOAuthCredentialStore`, `extensions/mcp/index.d.ts:39`; the default store/lockDir is `getAgentDir()`, `extensions/mcp/oauth.js:88-89`).
3. `/login` status text shows the private path while saving to base (cosmetic; `modes/interactive/interactive-mode.js:5063-5077`).
4. CLI parity: curated flags only; no `--continue/--resume`, `@file`, or subcommands; no trust prompt.
5. Preferences are an apply-time snapshot.
6. `models-store.json` is shared with ordinary Pi; Pi's `FileModelsStore` uses the same locked lexical path so cached custom model catalogs remain available across profiles.
7. Host pinned to tested Pi versions.
8. Session replacement is verified for RPC `new_session` with a declared legacy-config provider module; fork/switch are not verified.

## Tests and receipts

- `bun test test/effect/native/pi-context.test.ts`: schema/precedence; allowlisted preferences with provenance and no leak of other base settings keys; symlinked base `auth.json` stays lexical; rotation is not drift; missing/dangling base auth → `missing` + `PI_BASE_AUTH_MISSING` with the base listing unchanged; missing `models.json` is non-blocking and never created; per-file links refused; version/package/provider-module gates; isolated never references base; contribution shapes for all routes.
- `bun test test/effect/native/pi-context-native.test.ts` (installed Pi 1.4.0, skipped if absent), real generated host:
  - RPC uses private preferences and the base catalog, shows only the selected skill, and loads no base/project/home resources; base bytes and listing (recursive) are unchanged.
  - Print mode exits 0 with no request.
  - Off-allowlist flags and subcommands are refused.
  - Missing base auth and an unpinned version are refused with base unchanged.
  - A provider module survives `new_session`.
  - Cross-process: a canonical host-path write waits for the ordinary-session lock (no loss), and the alias twin loses the update.
- Mutation checks run against these tests: removing `modelsStorePath` fails RPC (cached model is absent); dropping the private trust gate fails RPC (trusted project settings switch the model); removing the host's missing-auth check fails the refusal test; removing the readiness gate fails the unit test.
- Probe receipts (real `pi`/host runs incl. a pseudo-terminal TUI `/quit`): [native-context-sdk-host-probe.json](native-context-sdk-host-probe.json), [native-context-base-agent-dir-probe.json](native-context-base-agent-dir-probe.json), [native-context-stage-a-probe.json](native-context-stage-a-probe.json).

Not covered here: integration into `plan.ts`/the launch and view modules (coordinator), Windows, other Pi releases, real provider sign-in or requests.
