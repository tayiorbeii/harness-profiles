# Phase 14 × adapters: `hprof report` listed / by-name semantics (E23, A12)

`hprof report` starts no native process, so `observed` stays unknown. Visibility (`listed` / `by-name-only`) and the counts `expectedListed` and `byNameLoadable` are filled in only where the adapter's semantics are evidenced. Otherwise they stay `unknown`. Only frontmatter keys are read.

| Adapter / route | Listed to the model | By-name loadable | Evidence |
| --- | --- | --- | --- |
| Pi | without `disable-model-invocation` | all selected | unchanged (existing) |
| OMP v2 (19.4.1) | without `hide` / `disable-model-invocation` (prompt listing filters `skill.hide`, `system-prompt.ts:1072`; it lists nothing without a skill reader) | all granted: hidden granted skills are still offered as commands and stay in `session.skills` | **Executed**: startup `available_commands_update` (`source: "skill"`) = byNameLoadable; `file:skill:fake` excluded |
| Claude v2 (2.1.74 / 2.1.178 / 2.1.333) | plugin skills without `disable-model-invocation` (description present in the captured model request) | all selected, as `hprof-<profile>:<name>` in init `skills` / slash commands | **Executed** on all three versions: init plugin skills = byNameLoadable; skills whose description is in the request = expectedListed |
| Claude v1, Codex | unknown (selected skills are reference text, not native skills) | unknown | — |

**Shadowing statements.** OMP gets a v2-specific statement: native filter, custom-directory precedence, launch-time qualification, and the read-tool caveat for listing. Claude v2 now says selected skills are namespaced plugin skills, so they cannot collide with bare-name skills, while the interplay with built-ins remains unknown.

**Tests.**
- `test/effect/reporting/adapters-native.test.ts` runs the real binaries through the public CLI: `hprof report` for the counts, `hprof run` for the observation.
  - OMP uses a synthetic ordinary context and `--offline`, with no prompt.
  - Claude uses the local 400 capture endpoint, a fake key and a fake `security`.
  - Codex checks that counts stay unknown.
- **Mutation controls.** Each of these fails the corresponding real test:
  - ignoring OMP's `hide` key;
  - treating Claude v2 as unknown.
