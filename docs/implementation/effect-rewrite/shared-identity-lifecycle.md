# Shared identity lifecycle on a live sdk-host profile (Phase 2 criteria 3 and 6, route level)

Test: `test/effect/native/shared-identity-lifecycle.test.ts`. A v2 profile with the default shared
identity runs through `hprof run … -- --mode rpc --no-session`: the generated SDK host on the
**real Pi 1.4.0**, a synthetic base agent dir and `PI_OFFLINE`, with no model request. While it runs,
the base `auth.json` is changed in three ways.

The live observation is RPC `set_model fakeprov/fake-model`. That runs Pi's `checkAuth`, which
re-reads the base auth file. The synthetic `models.json` provider has no `apiKey`, so availability
depends only on `auth.json`. After each scenario the test checks:
- what a fresh `hprof run` sees;
- that the private agent dir holds no `auth.json` copy;
- that `hprof remove … dev pi` leaves the base listing and bytes unchanged.

| Scenario during the live session | Live profile sees | Base afterwards | Subsequent launch | Private copy | `hprof remove` |
|---|---|---|---|---|---|
| (a) In-place rewrite by an ordinary-session writer (`test/fixtures/native-context/ordinary-writer.mjs`, installed `FileAuthStorageBackend`, default path) holding the lock, while the profile side writes through the generated host config's paths (`runtime-login.mjs`, public `ModelRuntime`) | credential (before and after) | `a`, `fakeprov`, `openai`: **no lost update**; the profile write waited for the ordinary lock (`sawBDoneWhileLocked: false`) | sees the updated file | none | base unchanged |
| (b) Rotation by rename (new inode) to a file without the provider, then to one with it | `no-credential`, then `credential`: **rotation is visible live in both directions** | `fakeprov` only | sees the rotated file | none | base unchanged |
| (c) Logout (delete) | `no-credential` | **live Pi recreates an empty `{}` base `auth.json`** through its own locked read (`FileAuthStorageBackend.ensureFileExists`). This is native behaviour, not hprof; any ordinary session on the base does the same | on the recreated empty file: the launch stays ready (env-provided provider keys still work; `hprof plan` notes the empty base auth.json from its size only, since 14d6d1e) and the profile starts with no stored credential (`Model not found`, available models `[]`). With the file actually absent: refused before mutation (`PI_BASE_AUTH_MISSING`, stdout empty, base listing unchanged) | none | base unchanged; hprof never recreates or repairs `auth.json` |

What this establishes:
- **Shared reference.** The sdk-host profile references the base `auth.json` directly. There is no
  copy, and rotation, rewrite and logout made by ordinary sessions are visible to the live profile
  and to later launches.
- **Lock identity.** Profile-side credential writes use the canonical base path, so they serialize
  with ordinary sessions through Pi's own lock. The failing twin (a per-file alias loses the update)
  is in `test/effect/native/pi-context-native.test.ts`.
- **Ownership.** `hprof remove` touches only owned profile state. It never deletes, recreates or
  rewrites base identity files.
- **Logout caveat.** After a logout, a running Pi session (profile or ordinary) can leave an empty
  `{}` base `auth.json` behind. hprof's missing-file refusal (`PI_BASE_AUTH_MISSING`) therefore
  applies only while the file is absent. An empty file is still the ordinary identity
  (env-provided keys keep working), so it does not block a launch. Since 14d6d1e the plan reports
  it as a non-blocking note, judged by file size only. It is neither hidden nor repaired.

Limits: a real provider sign-in/refresh, OAuth token rotation and a model request were not
exercised (synthetic API-key entries only). Observations are for Pi 1.4.0 on darwin-arm64.
