# Legacy transition: v0.1 CLI forms through the Effect CLI (Phase 6 criterion 5)

Test: `test/effect/cli/legacy-transition.test.ts`. Every command form in the old
`bin/hprof.js` help runs with **identical arguments** against a v1 manifest, through the v0.1 JS CLI
(`node bin/hprof.js`) and the Effect CLI (`src/main.ts`), on twin fixtures. A fake native Pi echoes
its argv, so launches can be compared.

| v0.1 form | Effect CLI result |
|---|---|
| `validate`, `list`, `resolve`, `inspect-pi`, `guidance`, `init <manifest> <state-root> <cwd>` | Same status. `--json` output is **deep-equal** to the old default JSON. |
| `plan <m> <p> [agent] [mode]` | Same status. Same version, manifest/fingerprint, profile, agent, mode, capability, roots, cwd and selected skills. **Intentional:** the plan id is recomputed, and v1 plans also carry `nativeContext` (`not-yet-resolved`). |
| `harness <m> <p> <agent> <mode> <surface>` | Same status, keys, surface, protocol and cwd, and the same trailing argv. The descriptor's leading argv invokes the Effect CLI itself instead of `node bin/hprof.js`. |
| `instructions <m>` | Plain text in both. |
| `apply`, `recover`, `run … -- <argv>`, `trial … -- <argv>`, `remove`, `rollback` (in sequence) | Same statuses. `run` and `trial` pass the same native argv (hprof-owned paths reduced to their last segment; trial dirs carry a random id). |

**Intentional output change:** results are human-readable by default. The old default JSON is
available unchanged behind `--json`.

Forms that are ambiguous, removed or changed now fail as **usage errors (exit 2, empty stdout)
before any write**. The test snapshots the whole fixture tree, including manifest bytes, and checks
the state root is never created.

| Form | v0.1 | Effect CLI |
|---|---|---|
| `help` subcommand, or no arguments | usage on stdout, exit 0 | exit 2, help on stderr (`--help` stays exit 0 on stdout) |
| unknown command | exit 1 | exit 2 |
| `run`/`trial` without `--` | exit 1 | exit 2 `USAGE` |
| `instructions <m> extra`, `init <m>` (wrong arity) | exit 1 | exit 2 |
| `plan … extra` | trailing argument silently ignored, exit 0 | exit 2 |
| `apply … extra` | trailing argument silently ignored and **state written** (negative control: the twin's footprint changes) | exit 2, no write |

State written by the v0.1 CLI (`old apply`) is either handled by the Effect CLI or refused with a
typed error and no change:
- `remove` removes it;
- `recover` verifies it and changes nothing;
- `apply` and `run … --` re-apply;
- `rollback` refuses with `VIEW_NO_PREVIOUS` and the state unchanged.

Nothing is guessed into a mutation.
