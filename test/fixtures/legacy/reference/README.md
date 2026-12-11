# Test-only contract reference

This frozen JavaScript reference supports differential and compatibility tests. It is not an installed CLI, alternate runtime, or published release. The product entrypoint is the TypeScript/Effect application under `src/`.

The reference resolves the pinned YAML dependency from the test checkout's `node_modules`. It requires no previous Git commits, extraction, symlinks, runtime copies, sign-in, or real credentials. Missing files or an incompatible dependency fail the test setup.
