// Public CLI seam for the read-only/export commands, ported from the v0.1
// exports/adapters(harness)/adoption(inspect, guidance)/manifest(init) tests.
import { BunServices } from "@effect/platform-bun"
import { describe, expect, test } from "bun:test"
import { Effect, FileSystem, Layer } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { inspectPi } from "../../../src/adoption/inspect.ts"
import { selfInvocation } from "../../../src/cli/selfInvocation.ts"
import { loadManifest } from "../../../src/domain/manifest.ts"
import { commandDescriptor, instructions } from "../../../src/exports/descriptors.ts"
import { fixture } from "../domain/fixture.ts"

const repo = path.resolve(import.meta.dir, "../../..")
const main = path.join(repo, "src/main.ts")
const hprof = (...args: Array<string>) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { cwd: os.tmpdir(), stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
const load = (file: string) => Effect.runPromise(loadManifest(file).pipe(Effect.provide(BunServices.layer)))

describe("instructions export", () => {
  test("deterministic compact reference; no defaults changed, no skill bodies, refuses an output file", async () => {
    const f = fixture()
    const settings = path.join(f.root, "work/.pi/settings.json")
    fs.mkdirSync(path.dirname(settings), { recursive: true })
    fs.writeFileSync(settings, "{\"quietStartup\":true}")
    const original = fs.readFileSync(settings)
    const output = hprof("instructions", f.file)
    expect(output.status).toBe(0)
    expect(output.stderr).toBe("")
    const manifest = await load(f.file)
    // Same text as the pure export, except the self-invocation of the test process vs the child.
    const child = { kind: "source" as const, executable: process.execPath, args: [main] }
    expect(output.stdout.trimEnd()).toBe(instructions(child, manifest).trimEnd())
    for (const phrase of [/Develop deliberately/, /Only an explicitly spawned child/, /requested by the operator/, /sibling repository/]) expect(output.stdout).toMatch(phrase)
    expect(output.stdout).not.toContain("# Fixture")
    expect(output.stdout).not.toContain("SKILL.md")
    expect(fs.readFileSync(settings)).toEqual(original)
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
    const agents = path.join(f.root, "work/AGENTS.md")
    fs.writeFileSync(agents, "When requested, read the export.\n")
    expect(hprof("instructions", f.file, agents).status).not.toBe(0)
    expect(fs.readFileSync(agents, "utf8")).toMatch(/When requested/)
  })

  test("descriptors re-invoke this program literally (source: bun + main.ts; no shell)", async () => {
    const f = fixture()
    const manifest = await load(f.file)
    const d = commandDescriptor(selfInvocation(), manifest, "dev", "pi", "strict", ["--print", "a & b"])
    expect(d.shell).toBe(false)
    expect(d.executable).toBe(process.execPath)
    expect(d.argv).toEqual([main, "run", f.file, "dev", "pi", "strict", "--", "--print", "a & b"])
    expect(d.cwd).toBe(f.data.profiles.dev.cwd)
  })
})

describe("harness descriptors", () => {
  test("literal, protocol-aware, no state or native record edits", () => {
    const f = fixture()
    for (const surface of ["orca", "herdr", "t3"]) {
      const r = hprof("harness", f.file, "dev", "pi", "strict", surface, "rpc", "--json")
      expect(r.status).toBe(0)
      const d = JSON.parse(r.stdout)
      expect(d.shell).toBe(false)
      expect(d.argv).toContain("--mode")
      expect(d.argv).toContain("rpc")
      expect(d.argv.slice(d.argv.indexOf("--"))).toEqual(["--", "--mode", "rpc", "--no-session"])
      expect(d.constraints.some((c: string) => /resume/.test(c))).toBe(true)
      expect(d.installation).toMatch(/no bot\/persona\/plugin/)
    }
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("unsupported adapters, non-Pi protocols and unknown surfaces fail with stable codes", () => {
    const f = fixture()
    f.data.targets.claude = { executable: "claude", env: [] }
    f.data.targets.hermes = { executable: "hermes", env: [] }
    f.save()
    const claudeRpc = hprof("harness", f.file, "dev", "claude", "degraded", "herdr", "rpc")
    expect(claudeRpc.status).toBe(1)
    expect(claudeRpc.stderr).toContain("error[EXPORT_PROTOCOL_UNSUPPORTED]")
    const hermes = hprof("harness", f.file, "dev", "hermes", "describe", "herdr")
    expect(hermes.status).toBe(1)
    expect(hermes.stderr).toContain("error[EXPORT_UNSUPPORTED_ADAPTER]")
    const surface = hprof("harness", f.file, "dev", "pi", "strict", "slack")
    expect(surface.status).toBe(2)
    expect(surface.stdout).toBe("")
  })
})

describe("inspect-pi and guidance", () => {
  test("existing-profile inventory keeps relative link context and never opens files inside the profile", async () => {
    const f = fixture()
    const existing = path.join(f.root, "old")
    const skills = path.join(existing, "skills")
    fs.mkdirSync(skills, { recursive: true })
    fs.symlinkSync(path.relative(skills, path.join(f.root, "authored/alpha")), path.join(skills, "alpha"), "dir")
    const originalTarget = fs.readlinkSync(path.join(skills, "alpha"))
    fs.symlinkSync(path.join(f.root, "missing"), path.join(skills, "broken"), "dir")
    for (const file of ["auth.json", "token.json", "settings.json"]) fs.writeFileSync(path.join(existing, file), "SECRET-NEVER-READ")
    fs.mkdirSync(path.join(existing, "sessions"))
    const opened: Array<string> = []
    const recordReads = Layer.effect(FileSystem.FileSystem, Effect.gen(function*() {
      const real = yield* FileSystem.FileSystem
      const track = (file: string) => { opened.push(file); if (file.startsWith(existing)) throw new Error("forbidden inventory read") }
      return { ...real, readFile: (file: string) => (track(file), real.readFile(file)), readFileString: (file: string, e?: string) => (track(file), real.readFileString(file, e)), open: (file: string, o?: any) => (track(file), real.open(file, o)) }
    })).pipe(Layer.provide(BunServices.layer))
    const manifest = await load(f.file)
    const report = await Effect.runPromise(inspectPi(manifest, existing).pipe(Effect.provide(Layer.merge(BunServices.layer, recordReads))))
    expect(opened.length).toBeGreaterThan(0) // the recorder saw the manifest-source SKILL.md reads
    expect(opened.every((file) => !file.startsWith(existing))).toBe(true)
    expect(report.skills[0]!.originalTarget).toBe(originalTarget)
    expect(report.skills[0]!.originalContext).toBe(skills)
    expect(report.skills[0]!.conflict).toBeNull()
    expect(report.skills[1]!.conflict).toBe("broken target")
    expect(JSON.stringify(report)).not.toContain("SECRET")
    expect(fs.readlinkSync(path.join(skills, "alpha"))).toBe(originalTarget)
    const cli = hprof("inspect-pi", f.file, existing, "--json")
    expect(cli.status).toBe(0)
    expect(JSON.parse(cli.stdout)).toEqual(JSON.parse(JSON.stringify(report)))
    const guidance = JSON.parse(hprof("guidance", f.file, "dev", "--json").stdout)
    expect(guidance.choices.join(" ")).toMatch(/Replacement.*Variant/s)
    expect(guidance.baseline).toMatch(/unknown/)
  })

  test("whole-directory skills link is described, not traversed; symlinked profile root refused", () => {
    const f = fixture()
    const existing = path.join(f.root, "old")
    fs.mkdirSync(existing)
    fs.symlinkSync(path.join(f.root, "authored"), path.join(existing, "skills"), "dir")
    const r = JSON.parse(hprof("inspect-pi", f.file, existing, "--json").stdout)
    expect(r.skills).toEqual([])
    expect(r.wholeDirectoryLink.action).toMatch(/no traversal/)
    fs.symlinkSync(existing, path.join(f.root, "alias"), "dir")
    const alias = hprof("inspect-pi", f.file, path.join(f.root, "alias"))
    expect(alias.status).toBe(1)
    expect(alias.stderr).toContain("error[INSPECT_NOT_PROFILE_DIRECTORY]")
  })
})

describe("validate, list, resolve, init", () => {
  test("read-only commands agree with the domain and create no state", () => {
    const f = fixture()
    expect(JSON.parse(hprof("validate", f.file, "--json").stdout)).toEqual({ valid: true })
    const list = JSON.parse(hprof("list", f.file, "--json").stdout)
    expect(list.map((s: any) => s.name).sort()).toEqual(["alpha", "beta", "gamma"])
    const resolved = JSON.parse(hprof("resolve", f.file, "dev", "--json").stdout)
    expect(resolved.selected.map((s: any) => s.id)).toEqual(["alpha", "gamma"])
    expect(hprof("resolve", f.file, "dev").stdout).toMatch(/^alpha\tauthored\t/m)
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("init creates mode-0600 manifest once and never overwrites", () => {
    const f = fixture()
    const file = path.join(f.root, "new.json")
    const first = hprof("init", file, path.join(f.root, "state2"), path.join(f.root, "work"))
    expect(first.status).toBe(0)
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    const before = fs.readFileSync(file)
    const again = hprof("init", file, path.join(f.root, "state3"), path.join(f.root, "work"))
    expect(again.status).toBe(1)
    expect(again.stderr).toContain("error[INIT_EXISTS]")
    expect(fs.readFileSync(file)).toEqual(before)
    const relative = hprof("init", path.join(f.root, "rel.json"), "relative/state", path.join(f.root, "work"))
    expect(relative.status).toBe(1)
    expect(relative.stderr).toContain("error[MANIFEST_INVALID]")
    expect(fs.existsSync(path.join(f.root, "rel.json"))).toBe(false)
  })
})
