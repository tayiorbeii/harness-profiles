// Portable grants through machine-local bindings (Phase 11, E22): one portable
// manifest against two host layouts, selection precedence, refusals before any
// write, unchanged machine-local manifests, descriptors and the split migration.
// Deterministic fixture coverage only: "mac"/"linux" are host LABELS on this
// machine, not executions on those operating systems.
import { afterEach, describe, expect, test } from "bun:test"
import { Result } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { applyBindings, splitManifest, validateBindings } from "../../../src/domain/bindings.ts"

const main = path.resolve(import.meta.dir, "../../../src/main.ts")
const roots: Array<string> = []
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }) })

const skill = (dir: string, name = path.basename(dir)) => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture skill ${name}.\n---\n`)
}
const OBSERVE = "console.log(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)}))"

/** A host layout with the same logical sources under its own root. */
const layout = (root: string, host: string) => {
  const base = path.join(root, host)
  for (const kind of ["authored", "manual", "managed", "drafts", "work"]) fs.mkdirSync(path.join(base, kind), { recursive: true })
  skill(path.join(base, "authored/alpha")); skill(path.join(base, "manual/beta")); skill(path.join(base, "managed/gamma")); skill(path.join(base, "drafts/draft"))
  fs.writeFileSync(path.join(base, "native.mjs"), OBSERVE)
  const bindings = {
    version: 1,
    host,
    stateRoot: path.join(base, "state"),
    sources: { authored: { root: path.join(base, "authored"), draftRoot: path.join(base, "drafts") }, manual: { root: path.join(base, "manual") }, managed: { root: path.join(base, "managed") } },
    profiles: { dev: { cwd: path.join(base, "work") } },
    targets: { pi: { executable: process.execPath, prefixArgs: [path.join(base, "native.mjs")] } }
  }
  const file = path.join(root, `${host}.bindings.json`)
  fs.writeFileSync(file, JSON.stringify(bindings, null, 2))
  return { base, file, bindings }
}

const setup = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-bindings-")))
  roots.push(root)
  const portable = {
    version: 1,
    sources: { authored: { origin: "authored", owner: "user" }, manual: { origin: "manual", owner: "user" }, managed: { origin: "managed", owner: "npx-skills" } },
    bindings: {},
    base: ["alpha", "beta"],
    profiles: { dev: { purpose: "Develop deliberately", add: ["gamma"], exclude: ["beta"] } },
    targets: { pi: { env: [] } }
  }
  const file = path.join(root, "profiles.portable.json")
  fs.writeFileSync(file, JSON.stringify(portable, null, 2))
  return { root, file, portable, mac: layout(root, "mac"), linux: layout(root, "linux") }
}

const hprof = (args: ReadonlyArray<string>, env: Record<string, string> = {}, cwd = os.tmpdir()) => {
  const base = { ...process.env }
  delete base.HPROF_BINDINGS; delete base.HPROF_HOST
  const r = Bun.spawnSync([process.execPath, main, ...args], { cwd, env: { ...base, ...env }, stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
const json = (r: ReturnType<typeof hprof>) => { expect(r.stderr).toBe(""); expect(r.status).toBe(0); return JSON.parse(r.stdout) }

describe("portable manifest + local bindings", () => {
  test("the same portable manifest resolves to each host's canonical paths, with visible origins", () => {
    const f = setup()
    const mac = json(hprof(["plan", f.file, "dev", "--json", "--bindings", f.mac.file], { HPROF_HOST: "mac" }))
    const linux = json(hprof(["--bindings", f.linux.file, "plan", f.file, "dev", "--json"], { HPROF_HOST: "linux" }))
    expect(mac.selected.map((s: any) => s.id)).toEqual(["alpha", "gamma"]); expect(linux.selected.map((s: any) => s.id)).toEqual(["alpha", "gamma"])
    for (const [plan, host] of [[mac, f.mac], [linux, f.linux]] as const) {
      expect(plan.cwd).toBe(path.join(host.base, "work"))
      expect(plan.stateRoot).toBe(path.join(host.base, "state"))
      expect(plan.selected.map((s: any) => s.path)).toEqual([path.join(host.base, "authored/alpha"), path.join(host.base, "managed/gamma")])
      expect(plan.prefixArgs).toEqual([path.join(host.base, "native.mjs")])
    }
    expect(mac.pathOrigins).toEqual({
      "/stateRoot": `bindings:${f.mac.file}#mac`,
      "/sources/authored/root": `bindings:${f.mac.file}#mac`,
      "/sources/authored/draftRoot": `bindings:${f.mac.file}#mac`,
      "/sources/manual/root": `bindings:${f.mac.file}#mac`,
      "/sources/managed/root": `bindings:${f.mac.file}#mac`,
      "/profiles/dev/cwd": `bindings:${f.mac.file}#mac`,
      "/targets/pi/executable": `bindings:${f.mac.file}#mac`,
      "/targets/pi/prefixArgs": `bindings:${f.mac.file}#mac`
    })
    expect(mac.id).not.toBe(linux.id)
    expect(fs.existsSync(f.mac.bindings.stateRoot)).toBe(false); expect(fs.existsSync(f.linux.bindings.stateRoot)).toBe(false)
  })

  test("selection precedence: --bindings, then HPROF_BINDINGS, then none (relative paths from the invocation cwd)", () => {
    const f = setup()
    const viaEnv = json(hprof(["plan", f.file, "dev", "--json"], { HPROF_BINDINGS: f.linux.file, HPROF_HOST: "linux" }))
    expect(viaEnv.cwd).toBe(path.join(f.linux.base, "work"))
    const flagWins = json(hprof(["plan", f.file, "dev", "--json", "--bindings", path.basename(f.mac.file)], { HPROF_BINDINGS: f.linux.file, HPROF_HOST: "mac" }, f.root))
    expect(flagWins.cwd).toBe(path.join(f.mac.base, "work"))
    const none = hprof(["plan", f.file, "dev"])
    expect(none.status).toBe(1); expect(none.stderr).toBe("hprof: error[MANIFEST_INVALID]: missing required field (at $.stateRoot)\n")
  })

  test("wrong host, unknown id, ambiguous, missing and grant-carrying bindings fail before any write", () => {
    const f = setup()
    const write = (name: string, data: unknown) => { const file = path.join(f.root, name); fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data)); return file }
    const cases: Array<[string, string, RegExp]> = [
      [f.mac.file, "linux", /^hprof: error\[BINDINGS_WRONG_HOST\]: bindings .*mac\.bindings\.json are for host "mac", this host is "linux" \(env:HPROF_HOST\)\n$/],
      [write("unknown.json", { ...f.mac.bindings, profiles: { dev: { cwd: f.mac.bindings.profiles.dev.cwd }, ghost: { cwd: "/tmp" } } }), "mac", /BINDINGS_UNKNOWN_ID\]: bindings name \/profiles\/ghost, which the manifest does not declare/],
      [write("missing.json", { ...f.mac.bindings, profiles: {} }), "mac", /BINDINGS_MISSING\]: \/profiles\/dev\/cwd has no value in the manifest or the bindings/],
      [write("grants.json", { ...f.mac.bindings, base: ["alpha"] }), "mac", /BINDINGS_INVALID\]: unknown field \(at \$\.base\)/],
      [write("selections.json", { ...f.mac.bindings, profiles: { dev: { cwd: f.mac.bindings.profiles.dev.cwd, add: ["draft"] } } }), "mac", /BINDINGS_INVALID\]: unknown field \(at \$\.profiles\.dev\.add\)/],
      [write("mcp.json", { ...f.mac.bindings, mcp: { servers: {} } }), "mac", /BINDINGS_INVALID\]: unknown field \(at \$\.mcp\)/],
      [write("secret.json", '{"host":"mac" "token":"SECRET-DO-NOT-LOG"}'), "mac", /BINDINGS_NOT_JSON\]: bindings must be valid JSON \(contents not logged\)/],
      [path.join(f.root, "absent.json"), "mac", /BINDINGS_UNREADABLE\]: bindings unreadable: NotFound \(.*absent\.json; selected by flag\)/]
    ]
    for (const [bindings, host, expected] of cases) {
      for (const command of [["plan", f.file, "dev"], ["apply", f.file, "dev"], ["run", f.file, "dev", "pi", "strict", "--"]]) {
        const r = hprof(["--bindings", bindings, ...command], { HPROF_HOST: host })
        expect(r.status).toBe(1); expect(r.stdout).toBe(""); expect(r.stderr).toMatch(expected); expect(r.stderr).not.toContain("SECRET-DO-NOT-LOG")
      }
    }
    // A value in both places is ambiguous, never silently overridden.
    const machineLocal = { ...f.portable, stateRoot: path.join(f.root, "elsewhere") }
    const ambiguous = write("ambiguous.manifest.json", machineLocal)
    const r = hprof(["apply", ambiguous, "dev", "--bindings", f.mac.file], { HPROF_HOST: "mac" })
    expect(r.stderr).toBe("hprof: error[BINDINGS_AMBIGUOUS]: /stateRoot is set in both the manifest and the bindings; keep exactly one\n")
    for (const dir of [f.mac.bindings.stateRoot, f.linux.bindings.stateRoot, path.join(f.root, "elsewhere")]) expect(fs.existsSync(dir)).toBe(false)
  }, 60_000)

  test("resolved values pass through every existing path, containment and draft check", () => {
    const f = setup()
    const write = (name: string, data: unknown) => { const file = path.join(f.root, name); fs.writeFileSync(file, JSON.stringify(data)); return file }
    const relative = write("relative.json", { ...f.mac.bindings, stateRoot: "state" })
    expect(hprof(["plan", f.file, "dev", "--bindings", relative], { HPROF_HOST: "mac" }).stderr).toMatch(/MANIFEST_INVALID\]: stateRoot: expected machine-local absolute path without traversal \(at \$\.stateRoot\)/)
    const nested = write("nested.json", { ...f.mac.bindings, sources: { ...f.mac.bindings.sources, manual: { root: f.mac.bindings.sources.authored.draftRoot } } })
    expect(hprof(["plan", f.file, "dev", "--bindings", nested], { HPROF_HOST: "mac" }).stderr).toMatch(/SOURCE_LAYOUT\]: approved and draft roots must be disjoint/)
    const overlap = write("overlap.json", { ...f.mac.bindings, stateRoot: f.mac.bindings.sources.authored.root })
    expect(hprof(["plan", f.file, "dev", "--bindings", overlap], { HPROF_HOST: "mac" }).stderr).toMatch(/PLAN_STATE_OVERLAP/)
  })

  test("machine-local manifests load unchanged: no origins in plans, same ids, HPROF_HOST irrelevant", () => {
    const f = setup()
    const machineLocal = { ...f.portable, stateRoot: f.mac.bindings.stateRoot, sources: Object.fromEntries(Object.entries(f.portable.sources).map(([id, s]) => [id, { ...s, ...(f.mac.bindings.sources as any)[id] }])), profiles: { dev: { ...f.portable.profiles.dev, cwd: f.mac.bindings.profiles.dev.cwd } }, targets: { pi: { ...f.portable.targets.pi, ...f.mac.bindings.targets.pi } } }
    const file = path.join(f.root, "local.json"); fs.writeFileSync(file, JSON.stringify(machineLocal))
    const plain = json(hprof(["plan", file, "dev", "--json"]))
    expect(plain.pathOrigins).toBeUndefined()
    expect(json(hprof(["plan", file, "dev", "--json"], { HPROF_HOST: "linux" })).id).toBe(plain.id)
    const viaBindings = json(hprof(["plan", f.file, "dev", "--json", "--bindings", f.mac.file], { HPROF_HOST: "mac" }))
    const { pathOrigins, id, manifest, manifestFingerprint, ...shared } = viaBindings
    const { id: _i, manifest: _m, manifestFingerprint: _f, ...plainShared } = plain
    expect(shared).toEqual(plainShared) // same resolved plan, only provenance differs
    expect(Object.keys(pathOrigins).length).toBeGreaterThan(0)
  })

  test("apply and run use the bound host; descriptors re-invoke with the explicit bindings file", () => {
    const f = setup()
    const env = { HPROF_HOST: "mac" }
    expect(hprof(["apply", f.file, "dev", "--bindings", f.mac.file], env).status).toBe(0)
    expect(fs.existsSync(path.join(f.mac.bindings.stateRoot, "profiles/dev/pi/receipt.json"))).toBe(true)
    const run = json(hprof(["run", f.file, "dev", "pi", "strict", "--bindings", f.mac.file, "--", "--print", "x"], env))
    expect(run.cwd).toBe(path.join(f.mac.base, "work")); expect(run.args.slice(-2)).toEqual(["--print", "x"])
    const d = json(hprof(["harness", f.file, "dev", "pi", "strict", "herdr", "--json"], { ...env, HPROF_BINDINGS: f.mac.file }))
    expect(d.argv.slice(d.argv.indexOf("--bindings"), d.argv.indexOf("--bindings") + 3)).toEqual(["--bindings", f.mac.file, "run"])
    const base = { ...process.env }; delete base.HPROF_BINDINGS
    const executed = Bun.spawnSync([d.executable, ...d.argv], { cwd: d.cwd, env: { ...base, HPROF_HOST: "mac" }, stdout: "pipe", stderr: "pipe" })
    expect(executed.stderr.toString()).toBe(""); expect(JSON.parse(executed.stdout.toString()).cwd).toBe(path.join(f.mac.base, "work"))
    const text = hprof(["instructions", f.file, "--bindings", f.mac.file], env).stdout
    expect(text).toContain(`depend on the local bindings file ${f.mac.file} (host mac)`)
    expect(text).toContain(`"--bindings",\n    ${JSON.stringify(f.mac.file)}`)
    expect(hprof(["instructions", f.file, "--bindings", f.mac.file], env).stdout).toBe(text)
  }, 30_000)

  test("split migration: preview, then two NEW files that load back to the same plan; never overwrites", () => {
    const f = setup()
    const machineLocal = { ...f.portable, stateRoot: f.mac.bindings.stateRoot, sources: Object.fromEntries(Object.entries(f.portable.sources).map(([id, s]) => [id, { ...s, ...(f.mac.bindings.sources as any)[id] }])), profiles: { dev: { ...f.portable.profiles.dev, cwd: f.mac.bindings.profiles.dev.cwd } }, targets: { pi: { ...f.portable.targets.pi, ...f.mac.bindings.targets.pi } } }
    const original = path.join(f.root, "local.json"); fs.writeFileSync(original, JSON.stringify(machineLocal)); const before = fs.readFileSync(original)
    const preview = json(hprof(["migrate", original, "--split-bindings", "studio", "--json"]))
    expect(preview.moved).toContain("/stateRoot"); expect(preview.moved).toContain("/targets/pi/prefixArgs")
    expect(preview.portable.stateRoot).toBeUndefined(); expect(preview.bindings.host).toBe("studio")
    const portable = path.join(f.root, "out.portable.json"); const bindings = path.join(f.root, "out.bindings.json")
    expect(hprof(["migrate", original, "--split-bindings", "studio", "--write", portable, "--write-bindings", bindings, "--expect", "0".repeat(64)]).stderr).toMatch(/MIGRATE_STALE_PREVIEW/)
    expect(fs.existsSync(portable) || fs.existsSync(bindings)).toBe(false)
    expect(hprof(["migrate", original, "--split-bindings", "studio", "--write", portable, "--write-bindings", bindings, "--expect", preview.previewId]).status).toBe(0)
    if (process.platform !== "win32") {
      expect(fs.statSync(portable).mode & 0o777).toBe(0o600)
      expect(fs.statSync(bindings).mode & 0o777).toBe(0o600)
    }
    expect(fs.readFileSync(original)).toEqual(before)
    const again = hprof(["migrate", original, "--split-bindings", "studio", "--write", portable, "--write-bindings", path.join(f.root, "other.json"), "--expect", preview.previewId])
    expect(again.stderr).toMatch(/MIGRATE_OUTPUT_EXISTS/); expect(fs.existsSync(path.join(f.root, "other.json"))).toBe(false)
    const fromOriginal = json(hprof(["plan", original, "dev", "--json"]))
    const fromSplit = json(hprof(["plan", portable, "dev", "--json", "--bindings", bindings], { HPROF_HOST: "studio" }))
    const strip = ({ id, manifest, manifestFingerprint, pathOrigins, ...rest }: any) => rest
    expect(strip(fromSplit)).toEqual(strip(fromOriginal))
    expect(hprof(["migrate", portable, "--split-bindings", "studio", "--bindings", bindings], { HPROF_HOST: "studio" }).stderr).toMatch(/BINDINGS_ALREADY_PORTABLE/)
  }, 30_000)
})

describe("pure resolution", () => {
  test("native base dirs and package paths bind at manifest and profile level (v2)", () => {
    const manifest = {
      version: 2, sources: {}, bindings: {}, base: [], targets: { pi: { executable: "pi", env: [] } },
      profiles: { dev: { purpose: "p", add: [], exclude: [], native: { pi: { identity: "shared" } } } },
      native: { pi: { route: "sdk-host" } }
    }
    const local = Result.getOrThrow(validateBindings({
      version: 1, host: "h", stateRoot: "/s",
      profiles: { dev: { cwd: "/w", native: { pi: { baseAgentDir: "/profile-base" } } } },
      native: { pi: { baseAgentDir: "/base", package: { root: "/pkg", node: "/node" } }, codex: { codexHome: "/codex" } }
    }))
    const resolved = Result.getOrThrow(applyBindings(manifest, local, "bindings:/b.json#h")) as any
    expect(resolved.data.native).toEqual({ pi: { route: "sdk-host", baseAgentDir: "/base", package: { root: "/pkg", node: "/node" } }, codex: { codexHome: "/codex" } })
    expect(resolved.data.profiles.dev.native.pi).toEqual({ identity: "shared", baseAgentDir: "/profile-base" })
    expect(resolved.origins["/native/pi/package"]).toBe("bindings:/b.json#h")
    expect(resolved.origins["/profiles/dev/native/pi/baseAgentDir"]).toBe("bindings:/b.json#h")
    const split = splitManifest(resolved.data, "h")
    expect(split.portable).toEqual({ ...manifest, targets: { pi: { env: [] } } }) // executable is machine-local too
    expect(split.bindings).toEqual({ version: 1, host: "h", stateRoot: "/s", profiles: { dev: { cwd: "/w", native: { pi: { baseAgentDir: "/profile-base" } } } }, targets: { pi: { executable: "pi" } }, native: { pi: { baseAgentDir: "/base", package: { root: "/pkg", node: "/node" } }, codex: { codexHome: "/codex" } } })
  })

  test("provider module paths split by id without moving version policy or depending on order", () => {
    const original = {
      stateRoot: "/state",
      native: { pi: { providerModules: [{ id: "bridge", path: "/host/bridge", version: "0.9.3" }, { path: "/host/legacy" }] } },
      profiles: { dev: { cwd: ".", native: { pi: { providerModules: [{ id: "bridge", path: "/host/other", version: "2" }] } } } }
    }
    const split = splitManifest(original, "host")
    const portable = split.portable as { native: { pi: { providerModules: Array<{ id: string; version?: string }> } }; profiles: { dev: { native: { pi: { providerModules: Array<{ id: string; version?: string }> } } } } }
    expect(portable.native.pi.providerModules).toEqual([{ id: "bridge", version: "0.9.3" }, { id: "module-2" }])
    expect(portable.profiles.dev.native.pi.providerModules).toEqual([{ id: "bridge", version: "2" }])
    const binding = Result.getOrThrow(validateBindings(split.bindings))
    expect(binding.native?.pi?.providerModules).toEqual({ bridge: "/host/bridge", "module-2": "/host/legacy" })
    portable.native.pi.providerModules.reverse()
    const loaded = Result.getOrThrow(applyBindings(portable, binding, "bindings:/b.json#host"))
    const resolved = loaded.data as { native: { pi: { providerModules: Array<{ id?: string; path: string; version?: string }> } }; profiles: typeof original.profiles }
    expect(resolved.native.pi.providerModules).toEqual([{ id: "module-2", path: "/host/legacy" }, original.native.pi.providerModules[0]!])
    expect(resolved.profiles.dev.native.pi.providerModules).toEqual(original.profiles.dev.native.pi.providerModules)
    expect(loaded.origins["/native/pi/providerModules/1/path"]).toBe("bindings:/b.json#host")
    expect(Result.isFailure(applyBindings(resolved, binding, "bindings:/b.json#host"))).toBe(true)
    portable.native.pi.providerModules.pop()
    expect(Result.isFailure(applyBindings(portable, binding, "bindings:/b.json#host"))).toBe(true)
    expect(Result.isFailure(validateBindings({ version: 1, host: "host", native: { pi: { providerModules: { bridge: { path: "/host/bridge", version: "0.9.3" } } } } }))).toBe(true)
  })

  test("bindings refuse every non-local key and invalid host labels", () => {
    for (const bad of [{ version: 1, host: "h", version2: 1 }, { version: 2, host: "h" }, { version: 1, host: "" }, { version: 1, host: "bad host" }, { version: 1, host: "h", native: { pi: { identity: "shared" } } }, { version: 1, host: "h", sources: { a: { origin: "authored" } } }, { version: 1, host: "h", targets: { pi: { env: ["X"] } } }]) {
      expect(Result.isFailure(validateBindings(bad))).toBe(true)
    }
  })
})

describe("split cleanup containment", () => {
  test("a failed split removes the bindings file only while it is still the file it created", async () => {
    const { Effect } = await import("effect")
    const { systemError } = await import("effect/PlatformError")
    const { previewSplit, writeSplit } = await import("../../../src/adoption/migrate.ts")
    const { loadManifest } = await import("../../../src/domain/manifest.ts")
    const { layer, realFs } = await import("../views/helpers.ts")
    const f = setup()
    const machineLocal = { ...f.portable, stateRoot: f.mac.bindings.stateRoot, sources: Object.fromEntries(Object.entries(f.portable.sources).map(([id, s]) => [id, { ...s, ...(f.mac.bindings.sources as any)[id] }])), profiles: { dev: { ...f.portable.profiles.dev, cwd: f.mac.bindings.profiles.dev.cwd } }, targets: { pi: { ...f.portable.targets.pi, ...f.mac.bindings.targets.pi } } }
    const original = path.join(f.root, "local.json"); fs.writeFileSync(original, JSON.stringify(machineLocal))
    const portable = path.join(f.root, "out.portable.json"); const bindings = path.join(f.root, "out.bindings.json")
    const user = path.join(f.root, "user.json"); fs.writeFileSync(user, "USER DATA\n")
    const services = layer({ fs: {
      writeFile: (file: string, data: Uint8Array, options?: any) => {
        if (file !== portable) return realFs.writeFile(file, data, options)
        // Another process renames a user file onto the bindings path; then the portable write fails.
        fs.renameSync(user, bindings)
        return Effect.fail(systemError({ _tag: "PermissionDenied", module: "test", method: "writeFile" }))
      }
    } })
    const exit = await Effect.runPromiseExit(Effect.gen(function*() {
      const split = yield* previewSplit(yield* loadManifest(original), "studio")
      return yield* writeSplit(split, split.previewId, portable, bindings)
    }).pipe(Effect.provide(services)) as any)
    expect(exit._tag).toBe("Failure")
    expect(fs.readFileSync(bindings, "utf8")).toBe("USER DATA\n")
    // Without interference, the bindings file hprof created is still cleaned up after a failed split.
    const portable2 = path.join(f.root, "out2.portable.json"); const bindings2 = path.join(f.root, "out2.bindings.json")
    const failing = layer({ fs: { writeFile: (file: string, data: Uint8Array, options?: any) =>
      file === portable2 ? Effect.fail(systemError({ _tag: "PermissionDenied", module: "test", method: "writeFile" })) : realFs.writeFile(file, data, options) } })
    const exit2 = await Effect.runPromiseExit(Effect.gen(function*() {
      const split = yield* previewSplit(yield* loadManifest(original), "studio")
      return yield* writeSplit(split, split.previewId, portable2, bindings2)
    }).pipe(Effect.provide(failing)) as any)
    expect(exit2._tag).toBe("Failure"); expect(fs.existsSync(bindings2)).toBe(false)
  })

  test("a reused inode does not make a user's file at the bindings path look like the one the split created", async () => {
    const { Effect } = await import("effect")
    const { systemError } = await import("effect/PlatformError")
    const { previewSplit, writeSplit } = await import("../../../src/adoption/migrate.ts")
    const { loadManifest } = await import("../../../src/domain/manifest.ts")
    const { layer, realFs } = await import("../views/helpers.ts")
    const f = setup()
    const machineLocal = { ...f.portable, stateRoot: f.mac.bindings.stateRoot, sources: Object.fromEntries(Object.entries(f.portable.sources).map(([id, s]) => [id, { ...s, ...(f.mac.bindings.sources as any)[id] }])), profiles: { dev: { ...f.portable.profiles.dev, cwd: f.mac.bindings.profiles.dev.cwd } }, targets: { pi: { ...f.portable.targets.pi, ...f.mac.bindings.targets.pi } } }
    const original = path.join(f.root, "local-ino.json"); fs.writeFileSync(original, JSON.stringify(machineLocal))
    const portable = path.join(f.root, "ino.portable.json"); const bindings = path.join(f.root, "ino.bindings.json")
    let first: any
    const services = layer({ fs: {
      // Linux overlay/ext4 hand a freed inode number to the next file (measured: 194-200/200 reuse), so
      // model a user file that lands on the bindings path with the created file's dev/ino.
      lstat: (file: string) => file !== bindings ? realFs.lstat(file) : Effect.map(realFs.lstat(file), (info) => (first ??= info, { ...info, dev: first.dev, ino: first.ino })),
      writeFile: (file: string, data: Uint8Array, options?: any) => {
        if (file !== portable) return realFs.writeFile(file, data, options)
        fs.unlinkSync(bindings); fs.writeFileSync(bindings, "USER DATA\n") // another process replaces it
        return Effect.fail(systemError({ _tag: "PermissionDenied", module: "test", method: "writeFile" }))
      }
    } })
    const exit = await Effect.runPromiseExit(Effect.gen(function*() {
      const split = yield* previewSplit(yield* loadManifest(original), "studio")
      return yield* writeSplit(split, split.previewId, portable, bindings)
    }).pipe(Effect.provide(services)) as any)
    expect(exit._tag).toBe("Failure")
    expect(fs.readFileSync(bindings, "utf8")).toBe("USER DATA\n")
  })
})
