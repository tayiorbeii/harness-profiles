# Implementation and verification status

`hprof` is a TypeScript/Effect CLI on Bun, with one product entrypoint, shared native identity where qualified, explicit skill/MCP grants, journaled owned views, portable bindings and read-only draft/report/render commands. See the [capability matrix](../../adapters.md).

This is **harness-profile filesystem lifecycle verification**, not cybersecurity testing. Tests cover creation, updates, changed symlink targets, stale metadata, partial writes, cleanup and recovery. Curation is not an OS sandbox; no experimental FFI layer is included.

## Current implementation checks

Verified from a fresh one-commit shallow clone with older Git objects absent:

- **306 tests passed, 0 failed, no skips; 2,614 assertions across 44 files.**
- Frozen install, Bun **1.4.5** runtime check and TypeScript check passed.
- All **45 reference-contract cases map to 62 tests**; the bundled differential reference actually ran.
- Standalone build and **14/14 cold-artifact checks** passed, including a new check that private identity/session files survive invalid ownership metadata. The new check fails against the pre-fix negative-control binary; all previous 13 assertions are retained.

All test references are checked in. No prior release, Git ancestor, archive extraction or external baseline checkout is needed. Reference JavaScript is test-only and is not shipped in the compiled CLI.

## Executed artifacts

Current implementation receipts under `artifacts/` passed **14/14** on each:

- **macOS arm64:** host, Node 24 smoke driver.
- **Linux arm64 glibc:** existing Node 24 container, no network, read-only work mount.
- **Linux arm64 musl:** Alpine 3.22 container, no network; signed libgcc/libstdc++ packages installed offline. The checksum-verified official Bun 1.4.5 musl runtime drove the smoke and was exposed as `node` for fake natives.

Receipts bind the exact `src`, `scripts` and `test` trees and dependency-input hashes. Their build commit is measurement provenance before documentation-only finalization, not another ancestor in the published initial snapshot. Source changes require new checks; documentation-only finalization does not change the tested implementation.

The suite includes compiled/relocated artifacts against version-qualified native harnesses using synthetic contexts and local capture endpoints. No real sign-in, personal Keychain access or paid provider request was required.

## Remaining external qualification

**Windows file links/junctions and Windows/Linux x64 execution are unverified.** Cross-builds and configured CI are not passes. See [testing instructions](../../testing.md) for the Windows handoff.

Native limits remain explicit: private Pi MCP OAuth under the SDK host; degraded Claude/Codex selection; source-level Codex refresh evidence; bounded OMP support; read-only Hermes/Orca rendering. These checks do not expand those guarantees.
