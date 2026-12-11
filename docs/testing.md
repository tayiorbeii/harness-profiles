# Testing and platform qualification

Use **Bun >= 1.3.0**, Node.js 24+, and Git. Native coding harnesses are optional for the general suite: version-qualified native cases report skips when their executable/package is unavailable. Never sign in or supply real credentials just to run these tests. Native tests use synthetic contexts and local capture endpoints.

## What these tests cover

This is **filesystem and lifecycle testing for harness profiles**, not cybersecurity testing. Cases cover normal creation/update/removal of profiles and their symlinks, link targets that change between sessions, stale ownership metadata, partial writes, cleanup and recovery. The intended result is to preserve source skills, native identity/session files and unrelated user files. Negative fixtures exercise those lifecycle error paths; they are not a claim of hostile-process isolation or a penetration-testing suite.

## General checks

```sh
bun install --frozen-lockfile
bun run check:runtime
bun run typecheck
bun run check:baseline
bun run test
bun run build
```

All reference fixtures are checked in. The suite and 45-case baseline checker work from the initial commit, a shallow clone, or a source archive; no previous Git objects or tar extraction are needed. The Node reference is test-only and is not part of the Effect CLI or compiled package. Missing reference files fail the suite instead of silently skipping parity checks.

## Windows handoff (PowerShell)

Run from the checkout directory. No native-agent installation or account is needed for the cold-artifact smoke:

```powershell
node -p "JSON.stringify({platform:process.platform,arch:process.arch,node:process.version})"
bun --version
bun install --frozen-lockfile
bun run check:runtime
bun run typecheck
bun run check:baseline
bun run test 2>&1 | Tee-Object -FilePath windows-tests.log
# Stop and report any nonzero exit code; do not treat skipped native cases as passed.
bun run build
$binary = if (Test-Path .\dist\hprof.exe) { '.\dist\hprof.exe' } else { '.\dist\hprof' }
node scripts/artifact-smoke.mjs $binary --receipt windows-smoke.json
bun test --timeout 30000 test/effect/views.test.ts test/effect/views 2>&1 | Tee-Object -FilePath windows-views.log
```

Report the commit, Bun/Node versions, CPU architecture, exit codes, `windows-smoke.json`, and view-test results. Review failure logs for personal paths before sharing them; do not send native configuration, authentication files, environment dumps, or the whole home directory.

Windows **file symlinks and directory junctions are separate checks**. If Windows denies link creation, report that capability failure; never copy skills or silently skip the contract to obtain a green result. Developer Mode or appropriate symlink privileges may be needed. A successful build or Linux run is not a Windows pass.

## Remaining qualification

Windows and Linux x64 execution remain open. An x64 Windows receipt qualifies Windows x64, not Linux x64. If an existing Linux x64/WSL runner is available, the same build and cold-artifact smoke can qualify it separately. Do not count the failed QEMU user-mode attempt as an hprof result: Bun itself crashed on that runner.

The current implementation passed all 14 cold checks on macOS arm64 and Linux arm64 glibc/musl. Receipts bind the implementation trees and dependency hashes; future source changes need fresh execution. The musl run used offline signed libgcc/libstdc++ packages and the official Bun musl runtime as its driver, also exposed as `node` for fake natives.
