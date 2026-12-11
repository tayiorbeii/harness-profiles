// Manifest v2 Pi composition through the public plan seam: identity policy,
// readiness gating, generated host/MCP files and launch data, base selection
// from the edge environment. Read-only: nothing is created or opened beyond
// entry kinds and allowlisted settings keys.
import { BunServices } from "@effect/platform-bun"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { loadManifest } from "../../../src/domain/manifest.ts"
import { planProfile, type Plan } from "../../../src/domain/plan.ts"
import { edgeHome, EdgeEnvironment } from "../../../src/native/compose.ts"
import { fixture } from "../domain/fixture.ts"

const main = path.resolve(import.meta.dir, "../../../src/main.ts")

const listing = (dir: string) =>
  (fs.readdirSync(dir, { recursive: true }) as Array<string>).sort().map((f) => [f, fs.lstatSync(path.join(dir, f)).isDirectory() ? "<dir>" : fs.readFileSync(path.join(dir, f), "utf8")])

const v2 = (opts: { auth?: boolean; native?: unknown; profileNative?: unknown; mcp?: boolean } = {}) => {
  const f = fixture()
  const base = path.join(f.root, "base")
  fs.mkdirSync(base)
  if (opts.auth !== false) fs.writeFileSync(path.join(base, "auth.json"), "{\"fake\":{\"type\":\"api_key\",\"key\":\"FAKE-SECRET-VALUE\"}}")
  fs.writeFileSync(path.join(base, "models.json"), "{\"providers\":{}}")
  fs.writeFileSync(path.join(base, "settings.json"), JSON.stringify({ defaultProvider: "fakeprov", defaultModel: "fake-model", defaultThinkingLevel: "low", packages: ["leak"], apiKey: "NOT-ALLOWLISTED" }))
  f.data.version = 2
  // Planning inspects the SDK metadata and executable kind; it never runs either.
  const piPackage = path.join(f.root, "pi-package")
  fs.mkdirSync(piPackage)
  fs.writeFileSync(path.join(piPackage, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "1.4.0" }))
  const node = fs.realpathSync(process.execPath)
  f.data.native = opts.native ?? { pi: { baseAgentDir: base, package: { root: piPackage, node } } }
  if (opts.profileNative) f.data.profiles.dev.native = opts.profileNative
  f.data.profiles.dev.settings = { pi: { defaultModel: "fake-private" } }
  if (opts.mcp) {
    f.data.mcp = { servers: { docs: { command: "node", args: ["/opt/docs.mjs"], env: { DOCS_TOKEN: "${DOCS_TOKEN}" } }, other: { command: "node", args: ["/opt/other.mjs"] } }, base: ["docs"] }
  }
  f.save()
  return { ...f, base, node }
}
const plan = (file: string, env: { PI_CODING_AGENT_DIR?: string; HOME?: string } = {}) =>
  Effect.runPromise(
    Effect.flatMap(loadManifest(file), (m) => planProfile(m, "dev", "pi", "strict")).pipe(
      Effect.provideService(EdgeEnvironment, env),
      Effect.provide(BunServices.layer)
    )
  ) as Promise<Plan>

describe("edge home directory", () => {
  const profile = "C:\\Users\\u"
  test("a set HOME wins on every platform", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      expect(edgeHome({ HOME: "/h", USERPROFILE: profile }, platform)).toBe("/h")
    }
  })
  test("USERPROFILE is the fallback on win32 when HOME is unset or empty", () => {
    expect(edgeHome({ USERPROFILE: profile }, "win32")).toBe(profile)
    expect(edgeHome({ HOME: "", USERPROFILE: profile }, "win32")).toBe(profile)
  })
  test("USERPROFILE is never read off win32; no home is undefined", () => {
    expect(edgeHome({ USERPROFILE: profile }, "linux")).toBeUndefined()
    expect(edgeHome({ HOME: "", USERPROFILE: profile }, "darwin")).toBeUndefined()
    expect(edgeHome({}, "win32")).toBeUndefined()
    expect(edgeHome({ HOME: "", USERPROFILE: "" }, "win32")).toBeUndefined()
  })
})

describe("v2 Pi composition (default shared identity via sdk-host)", () => {
  test("ready plan: canonical base references, private settings snapshot, generated host, launch through node", async () => {
    const f = v2({ mcp: true })
    const before = listing(f.base)
    const p = await plan(f.file)
    const ctx = p.nativeContext as any
    expect(ctx.identity).toBe("shared")
    expect(ctx.route).toBe("sdk-host")
    expect(ctx.readiness).toBe("ready")
    expect(ctx.auth).toMatchObject({ path: path.join(f.base, "auth.json"), sharing: "shared-canonical", readiness: "ready" })
    expect(ctx.mcpAuth.sharing).toBe("private")
    // Allowlisted keys only: explicit profile model wins, base provider/thinking inherited, nothing else copied.
    expect(p.settings).toMatchObject({ defaultProvider: "fakeprov", defaultModel: "fake-private", defaultThinkingLevel: "low", packages: [], extensions: [] })
    expect(JSON.stringify(p)).not.toContain("NOT-ALLOWLISTED")
    expect(JSON.stringify(p)).not.toContain("FAKE-SECRET-VALUE")
    expect(JSON.stringify(p.settings)).not.toContain("leak")
    expect(p.generated!.map((g) => g.relative).sort()).toEqual(["hprof-mcp.mjs", "hprof-pi-host.json", "hprof-pi-host.mjs"])
    const launch = p.launch as any
    expect(launch.executable).toBe(f.node)
    expect(launch.args).toEqual([{ generated: "hprof-pi-host.mjs" }])
    expect(launch.env).toEqual({ PI_CODING_AGENT_DIR: p.privateRoot })
    expect(launch.envNames).toEqual(["DOCS_TOKEN"])
    const hostConfig = JSON.parse(p.generated!.find((g) => g.relative === "hprof-pi-host.json")!.content)
    expect(hostConfig.baseAgentDir).toBe(f.base)
    expect(hostConfig.extensions).toEqual([]); expect(hostConfig.mcpExtensions).toEqual(["hprof-mcp.mjs"])
    expect(p.mcp!.selected).toEqual(["docs"])
    expect(p.limitations!.some((l) => /MCP OAuth is private/.test(l))).toBe(true)
    // Planning created and changed nothing.
    expect(listing(f.base)).toEqual(before)
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("missing base auth.json: readiness missing, launch refused with PI_BASE_AUTH_MISSING, base untouched", async () => {
    const f = v2({ auth: false })
    const before = listing(f.base)
    const p = await plan(f.file)
    expect((p.nativeContext as any).readiness).toBe("missing")
    expect(p.launch).toEqual({ refused: { code: "PI_BASE_AUTH_MISSING", message: expect.stringContaining("sign in with ordinary pi first") } })
    expect(p.generated).toEqual([])
    expect(listing(f.base)).toEqual(before)
    expect(fs.existsSync(path.join(f.base, "auth.json"))).toBe(false)
    const human = Bun.spawnSync([process.execPath, main, "plan", f.file, "dev"], { cwd: os.tmpdir(), stdout: "pipe", stderr: "pipe" })
    expect(human.exitCode).toBe(0)
    expect(human.stdout.toString()).toMatch(/readiness missing -> launch refused \[PI_BASE_AUTH_MISSING\]/)
  })

  test("an empty base auth.json ({} after a live logout) stays the ordinary identity but is reported, by size only", async () => {
    const f = v2()
    fs.writeFileSync(path.join(f.base, "auth.json"), "{}")
    const before = listing(f.base)
    const p = await plan(f.file)
    expect((p.nativeContext as any).readiness).toBe("ready")
    expect((p.nativeContext as any).auth.note).toMatch(/stores no credentials/)
    expect(listing(f.base)).toEqual(before)
    fs.writeFileSync(path.join(f.base, "auth.json"), "{\"fake\":{\"type\":\"api_key\",\"key\":\"FAKE\"}}")
    expect((await plan(f.file)).nativeContext as any).not.toMatchObject({ auth: { note: expect.stringMatching(/stores no credentials/) } })
  })

  test("unbound Pi package or per-file links are refused with their own codes", async () => {
    const unbound = v2({ native: { pi: {} }, profileNative: undefined })
    const p1 = await plan(unbound.file, { HOME: path.join(unbound.root, "home") })
    // No package binding: the SDK host cannot run, whatever the base state.
    expect((p1.nativeContext as any).readiness).toBe("blocked:pi-package-unbound")
    expect((p1.launch as any).refused.code).toBe("PI_PACKAGE_UNBOUND")
    const links = v2({ profileNative: { pi: { route: "per-file-links" } } })
    const p2 = await plan(links.file)
    expect((p2.nativeContext as any).readiness).toBe("blocked:native-lock-identity")
    expect((p2.launch as any).refused.code).toBe("PI_LOCK_IDENTITY")
  })

  test("base selection precedence: explicit binding, then PI_CODING_AGENT_DIR, then ~/.pi/agent", async () => {
    const f = v2()
    delete f.data.native.pi.baseAgentDir
    f.save()
    const viaEnv = await plan(f.file, { PI_CODING_AGENT_DIR: f.base, HOME: "/nonexistent-home" })
    expect((viaEnv.nativeContext as any).base).toEqual({ agentDir: f.base, selectedBy: "env:PI_CODING_AGENT_DIR" })
    const home = path.join(f.root, "home")
    fs.mkdirSync(path.join(home, ".pi"), { recursive: true })
    fs.symlinkSync(f.base, path.join(home, ".pi", "agent"), process.platform === "win32" ? "junction" : "dir")
    const viaHome = await plan(f.file, { HOME: home })
    expect((viaHome.nativeContext as any).base).toEqual({ agentDir: path.join(home, ".pi", "agent"), selectedBy: "default:~/.pi/agent" })
    f.data.native.pi.baseAgentDir = f.base
    f.save()
    const viaBinding = await plan(f.file, { PI_CODING_AGENT_DIR: path.join(f.root, "elsewhere") })
    expect((viaBinding.nativeContext as any).base.selectedBy).toBe("manifest")
  })

  test("isolated identity: private root, no base references, settings carry only explicit preferences", async () => {
    const f = v2({ profileNative: { pi: { identity: "isolated" } } })
    const p = await plan(f.file)
    const ctx = p.nativeContext as any
    expect(ctx.route).toBe("isolated")
    expect(ctx.auth.sharing).toBe("private")
    expect(JSON.stringify(ctx)).not.toContain(path.join(f.base, "auth.json"))
    expect(p.settings).toMatchObject({ defaultModel: "fake-private" })
    expect((p.settings as any).defaultProvider).toBeUndefined()
    expect((p.launch as any).env.PI_CODING_AGENT_DIR).toBe(p.privateRoot)
    expect((p.launch as any).args).toContain("--no-extensions")
  })

  test("v2 fragments are refused in v1 manifests", () => {
    const f = fixture()
    f.data.native = { pi: { identity: "isolated" } }
    f.save()
    const r = Bun.spawnSync([process.execPath, main, "plan", f.file, "dev", "--json"], { cwd: os.tmpdir(), stdout: "pipe", stderr: "pipe" })
    expect(r.exitCode).toBe(1)
    expect(JSON.parse(r.stderr.toString()).error.message).toMatch(/requires manifest version 2 \(at \$\.native\)/)
  })
})
