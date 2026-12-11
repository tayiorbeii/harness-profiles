# Final-review fixes in native-context modules (main bd07db5 review)

Red-first: each failing test was written and run before its fix; the red output is quoted below.

## D1a (E14) — an explicit `native.claude.configDir` changed the Keychain item while the plan said shared/ready

- **Fix** (`src/native/claude/context.ts`, `selectClaudeBase`). Shared identity now requires the launch root decision to equal the ordinary environment's:
  - ordinary unset, and the binding lexically equal (NFC, `path.normalize`) to `$HOME/.claude` → stays unset (`rootValue: null`, ordinary item);
  - ordinary set to X, and the binding exactly X (NFC; Claude hashes the exact string) → set X;
  - anything else → `blocked:claude-config-dir-differs-from-ordinary` / `CLAUDE_CONFIG_DIR_DIFFERS`. The message names the item the binding would select and the ordinary item.
- **Red** (`claude-codex-context.test.ts` "D1a…", before the fix): `Expected: "unset"  Received: "set"`.
- **Green:** both directions plus a trailing-slash variant of a set value.
- **Mutations** (each fails the D1a test): dropping the differs gate; treating every binding as reproducing.
- **Reviewer repro** `f1-claude-keychain.sh` after the fix: the binding equal to `$HOME/.claude` gives `keychain "Claude Code-credentials"` and `rootValue null`.

## D1b (E7) — note accuracy for an explicit Pi base that is another spelling of the ordinary dir

**Premise challenged with evidence; the coordinator accepted.** Real Pi 1.4.0 backend: writer A via `PI_CODING_AGENT_DIR=T/home/.pi/agent` (`.pi` → `../real`) held the lock while writer B used `T/real/agent`. B waited 5.2 s, and survivors were `[a, b, seed]`, so there was no lost update. `proper-lockfile` `realpath:false` skips resolving the *file*, but `mkdir(<dir>/auth.json.lock)` resolves symlinked parents. Only a symlink at `auth.json` splits the lock, and that case stays refused.

**Fix** (`src/native/pi/context.ts`). `inspectPiContext` compares an explicit base with the ordinary selection (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`), reading only realpaths. Resulting notes:
- lexically equal → unchanged ("same path and lock identity as ordinary Pi sessions");
- same realpath → ready, "a different spelling of the ordinary base dir <ordinary>; Pi's lock directory resolves through parent directories to the same physical path (tested), so ordinary sessions share this identity";
- different → ready, "a different base agent dir than ordinary sessions (<ordinary>); they do not share this identity".

**Evidence:**
- Red (`pi-context.test.ts` "D1b…"): the received note was "same path and lock identity as ordinary Pi sessions" where the alias note was expected.
- Real backend (`pi-context-native.test.ts`): "D1b: a parent-directory alias spelling … shares the native lock" gives no lost update, the host waited, and keys were `[a, openai, seed]`. The failing file-alias twin is kept as the refused contrast.
- Mutation: forcing realpath-equal to `different` fails the D1b test.

## U1 — v2 Pi plans showed v1 capability and controls

- **Fix:** `piV2Capability` (v2 only), plus route-specific `nativeControls`:
  - sdk-host: resource loader `noSkills`/`noExtensions` + explicit skills, provider modules and the MCP module;
  - base-agent-dir and isolated: CLI flags.

  v1 keeps `capabilities.pi`, and v1 plan ids and parity tests are unchanged.
- **Red** (`plan-v2-labels.test.ts`): the v2 limitations still read "extensions, MCP, ambient context, prompts and themes disabled".

## U3 — Codex trusted-project `.codex` MCP caveat only when MCP was selected

`composeCodex` now always includes it. Red: `expect(...).toContain(CODEX_PRIVATE_HOME_MCP)` failed with no selection.

## P1, P3

- **P1:** the `src/native/codex/mcp.ts` header now describes the private-`CODEX_HOME` strict route, for interactive and exec alike.
- **P3:** `PI_BASE_AUTH_MISSING` says when the base was selected from `PI_CODING_AGENT_DIR=<p>`, and that inside a curated hprof child this is the profile's private dir, so `native.pi.baseAgentDir` should be bound explicitly. Red: the message lacked "selected from PI_CODING_AGENT_DIR".

## Checks at this commit

- `bun run test`: 273 pass / 0 fail.
- tsc: clean.
- `bun run check:baseline`: 45 v0.1 tests mapped to 62.
- Legacy `scripts/test.js`: removed at cutover.

## D3 (E8) — the generated Pi host silently replaced an unresolvable requested default model

Parent audit repro (`parent-model-default-repro.json`): requested `missing-provider/missing-model`, yet `hprof run … strict` exited 0 on `fakeprov/available-fallback` with empty stderr.

**Fix** (`src/native/pi/context-host.ts`; `defaults` origins in `hprof-pi-host.json` from `src/native/pi/context.ts`):
- After declared extensions/providers load, and when no CLI `--model`/`--models` chose a model, the host applies Pi's own default rule (`findInitialModel`, `dist/core/model-resolver.js:397-411`) through the public `ModelRuntime` methods `getModel` and `hasConfiguredAuth`. Both keys must be set, the model must be in the catalog, and its provider must have credentials.
- Otherwise, when Pi would substitute another available model (`getAvailableSnapshot()` non-empty), the host exits 1 before creating the session.
- The refusal names each key, its value and its origin (base | profile), and says no fallback was chosen.
- With no model available at all (e.g. signed out), nothing can be substituted, so Pi's no-model state stands. This keeps the `shared-identity-lifecycle (c)` behaviour.
- No new parser, no credential reads, no model requests.

**Red**, `test/effect/native/pi-model-default.test.ts` through `hprof run … pi strict -- --mode rpc --no-session` on real Pi 1.4.0, before the fix:
```
(fail) … 1: an inherited base default that does not resolve fails actionably; no fallback chosen   Expected: not 0
(fail) … 2: an explicit profile settings.pi model that does not resolve fails, naming the profile origin   Expected: not 0
(pass) … 3: a valid CLI --model wins over an unresolvable default
(pass) … 4: no defaults at all keeps Pi's automatic selection
```

**Green:** cases 1–4, plus 5 (an unusable default with nothing available starts without a model, no substitution). Base bytes and listing are unchanged in all five. Refusal text:
```
hprof-pi-host: requested default model defaultProvider=fakeprov (base), defaultModel=missing-model (base) cannot be used: the model is not in this Pi context's catalog (models.json, built-ins, declared provider modules); no fallback model was chosen. Fix profile settings.pi or the base settings.json, or pass --model.
```

**Mutations:**
- Without the check, cases 1–2 fail (the red above).
- Without the availability condition, `shared-identity-lifecycle (c)` fails: the signed-out profile is refused instead of starting without a model.

**Checks:** `bun run test` 278 pass / 0 fail; tsc clean; `check:baseline` ok. Artifacts were not refreshed.
