# PR #1 CI repair and dependency review

## Failure evidence

[GitHub Actions run 47433698909](https://github.com/tayiorbeii/harness-profiles/actions/runs/47433698909) on PR head `323b42a` reported 3 Linux, 9 macOS, and 53 Windows test failures. The Linux failures reproduced with an empty home directory: a read-only plan test needed metadata from a developer's installed Pi. It now uses a disposable SDK metadata fixture. The portable-config tests that create host-specific bindings supply an explicit test host label. Windows failures included short-vs-long temp paths, CRLF checkouts, POSIX-only assertions, path separators, and executable suffixes. The workflow still runs the full suite on all three OS jobs. The Windows cold-smoke receipt explicitly records POSIX signal tests as not applicable; link failures still fail the applicable tests.

The runner warned checkout and artifact upload targeted Node 20; the `DEP0040` stack traced to the bundled `actions/upload-artifact@v4` entrypoint. All four workflow actions now pin releases declaring `node24`; the workflow also selects Node 24 for its own scripts. Running the old and new upload entrypoints locally with Node 24 and no upload inputs produced `DEP0040` only for v4. This checks startup, not an actual upload.

## Dependency review

The exact action pins were checked against their upstream `action.yml` manifests to confirm `node24` targets. npm metadata confirmed `@effect/platform-bun@4.2.0` requires `@effect/platform-node-shared@4.2.0` and peers with `effect@^4.2.0`; an installed `yaml@2.9.1` parse/stringify round trip passed. The lockfile updates the three Effect packages together and TypeScript to 7.0.2. YAML 2.9.1 was the only remaining direct update: it failed the bundled v0.1 reference's exact 2.9.0 dependency check on both platforms. Keeping 2.9.0 restored all 23 affected tests without changing the reference or weakening parity. Frozen install and typecheck passed, and `bun audit` reported no advisories.

## Execution evidence

Final checks with the CI fixes (`4d804ef`) and updated lockfile both exited 0 on macOS arm64 (Node 24.22.2: 276 passed, 52 skipped) and Linux arm64 (Node 24.23.0: 265 passed, 63 skipped). On both platforms, runtime verification, typecheck, baseline mapping, build, and all 14 cold-artifact checks passed.

After `267dec1` was pushed, [hosted CI](https://github.com/tayiorbeii/harness-profiles/actions/runs/47439835801) passed on Ubuntu and failed on macOS (1 test) and Windows (6 tests). The macOS failure was the Pi SDK setup test: its direct setup and plan subprocesses did not get the fixture host label already supplied by the suite’s CLI helper. A deliberately invalid `HPROF_HOST` reproduced the same `BINDINGS_INVALID` error locally. Sharing the fixture label fixed the reproduction; all seven workspace repository tests and typecheck passed.

On Windows, four failed tests reached the same `repo-checkpoint` root check: Git for Windows and the filesystem spelled the same path with different separators. Checkpoint now asks Git whether the directory is inside a worktree with an empty path prefix. The integration test also checks that a subdirectory and the Git metadata directory are refused. The other two failures were test assertions: only one of two POSIX mode assertions was guarded, and the human plan expected slash-separated paths. Both now use platform-appropriate assertions.
