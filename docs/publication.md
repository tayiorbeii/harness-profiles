# Publication and hygiene checklist

- Runtime code lives under `src/`; the Node reference under `test/fixtures/` is test-only and is not compiled or installed.
- Tests, the 45-case contract map, build, and packaging work on ordinary shallow CI checkouts without relying on earlier commits.
- Real workstation paths, private research/feedback notes, operator/session logs, credentials, machine-local bindings, and generated runtime artifacts must remain excluded from Git. Documentation paths, test identities, and test credentials are synthetic.
- Repository license is [MIT](../LICENSE). Packaged artifacts emit third-party notices (including bundled dependencies, Bun runtime notice, and the embedded MIT-licensed T3 Code hook fixture) in `NOTICES.md`.

Enable the pre-commit guard after cloning so Git rejects force-added session logs, plans, and local harness state:

```sh
git config --local core.hooksPath .githooks
```

Before publishing or cutting a release:

```sh
sh .githooks/pre-commit
gitleaks git --log-opts=--all --redact --no-banner .
bun run check:runtime && bun run typecheck && bun run check:baseline && bun run test
git status --short
```

See [testing.md](testing.md) for platform verification scope.
