// claude-bridge variant through PRODUCTION `hprof t3-pi PROFILE claude-bridge -- ...` on the REAL installed
// Pi 1.4.0. The declared pi-claude-bridge module is metadata-qualified by hprof (no code runs there) and
// evaluated only by Pi's public extension loader through the generated wrapper, which checks capability,
// named factory and returned binding identity at load. The actual isolated candidate is loaded from a
// managed-like copy WITHOUT its dev-installed Pi peers (Pi's loader must supply them). No Claude process,
// provider turn, network, private config or installed Bridge: inventory registers Bridge without a turn.
// Real Bridge sessions are refused (managed policy gate); extension-disabled roles never load Bridge;
// a claude-bridge CLI fork is gated by the Bridge context stamp in the owner record.
import { BunServices } from "@effect/platform-bun"
import { afterEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { pathToFileURL } from "node:url"
import { loadManifest } from "../../src/domain/manifest.ts"
import { resolveProfile } from "../../src/domain/skills.ts"
import { SUPPORTED_BRIDGE } from "../../src/integrations/t3/bridge.ts"
import { bridgeContextStamp } from "../../src/integrations/t3/bridge-context.ts"
import { t3OwnershipSource } from "../../src/integrations/t3/ownership.ts"
import { main } from "./launch/helpers.ts"
import { available, environment, hostFixture, type HostFixture, write } from "./t3/host-fixture.ts"

const CANDIDATE = process.env.HPROF_BRIDGE_CANDIDATE
const candidateAvailable = (() => {
  if (!CANDIDATE || !fs.existsSync(path.join(CANDIDATE, "node_modules"))) return false
  try {
    return JSON.parse(fs.readFileSync(path.join(CANDIDATE, "package.json"), "utf8")).version === SUPPORTED_BRIDGE.version
  } catch {
    return false
  }
})()
const INVENTORY = ["--mode", "rpc", "--no-session", "--offline"]
const CAPABILITY = [...INVENTORY, "--no-extensions", "--no-tools"]

const scratch: Array<string> = []
afterEach(() => { for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })
const tmp = (prefix: string) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}

/** A synthetic pi-claude-bridge package (metadata + JS entry); never the real Bridge. */
const syntheticBridge = (version: string, source: string) => {
  const dir = tmp("hprof-bridge-synthetic-")
  write(path.join(dir, "package.json"), JSON.stringify({ name: "pi-claude-bridge", version, type: "module", pi: { extensions: ["./index.js"] } }))
  write(path.join(dir, "index.js"), source)
  return dir
}

/** The actual candidate as a managed install would have it: its own runtime deps, NO Pi peers. */
const managedCandidate = () => {
  const candidate = CANDIDATE!
  const dir = tmp("hprof-bridge-managed-")
  fs.copyFileSync(path.join(candidate, "package.json"), path.join(dir, "package.json"))
  fs.cpSync(path.join(candidate, "src"), path.join(dir, "src"), { recursive: true })
  fs.mkdirSync(path.join(dir, "node_modules"))
  for (const entry of fs.readdirSync(path.join(candidate, "node_modules"))) {
    if (entry === "@earendil-works" || entry === "typebox" || entry.startsWith(".")) continue
    fs.symlinkSync(path.join(candidate, "node_modules", entry), path.join(dir, "node_modules", entry))
  }
  return dir
}

const declare = (f: HostFixture, bridge: string) => {
  f.data.native.pi.providerModules.push({ path: bridge })
  f.save()
}

const rpc = (f: HostFixture, argv: ReadonlyArray<string>, env: Record<string, string> = {}) => {
  const child = Bun.spawn([process.execPath, main, "t3-pi", "ui-expert", "claude-bridge", "--", ...argv], { cwd: f.caller, env: { ...environment(f), ...env }, stdin: "pipe", stdout: "pipe", stderr: "pipe" })
  const waiting = new Map<string, (message: any) => void>()
  let pending = ""
  const stdout = (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of child.stdout) {
      pending += decoder.decode(chunk, { stream: true })
      for (let i = pending.indexOf("\n"); i >= 0; i = pending.indexOf("\n")) {
        const message = JSON.parse(pending.slice(0, i))
        pending = pending.slice(i + 1)
        if (message.type === "response" && waiting.has(message.id)) {
          waiting.get(message.id)!(message)
          waiting.delete(message.id)
        }
      }
    }
  })()
  const stderr = new Response(child.stderr).text()
  let serial = 0
  const send = (body: Record<string, unknown>) => new Promise<any>((resolve, reject) => {
    const id = `b-${++serial}`
    const timer = setTimeout(async () => reject(new Error(`no response to ${String(body.type)}: ${await Promise.race([stderr, new Promise((r) => setTimeout(() => r("(stderr pending)"), 100))])}`)), 30_000)
    waiting.set(id, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ id, ...body })}\n`)
    child.stdin.flush()
  })
  const close = async () => {
    child.stdin.end()
    const code = await child.exited
    await stdout
    return { code, stderr: await stderr }
  }
  return { send, close }
}
const once = (f: HostFixture, argv: ReadonlyArray<string>, env: Record<string, string> = {}) => {
  const r = Bun.spawnSync([process.execPath, main, "t3-pi", "ui-expert", "claude-bridge", "--", ...argv], { cwd: f.caller, env: { ...environment(f), ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }
}
/** Recursive listing; Bun's own transpiler cache (written by the hprof process under HOME) is not Bridge state. */
const listing = (dir: string) =>
  fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as Array<string>).filter((p) => p !== "Library" && !p.startsWith(path.join("Library", "Caches"))).sort() : []
const bridgeStore = (f: HostFixture) => path.join(f.root, "state", "integrations", "t3", "profiles", "ui-expert", "claude-bridge")

/**
 * A Bridge-only profile default (no other model in its defaults) and three owned Pi-shaped Bridge
 * sources: same context stamp, no stamp, changed stamp. The synthetic Bridge must never load.
 */
const bridgeOnlyForks = async (configure: (f: HostFixture) => void = () => {}) => {
  const f = hostFixture()
  const ran = path.join(f.markers, "bridge-ran")
  declare(f, syntheticBridge(SUPPORTED_BRIDGE.version, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(ran)}, "1"); throw new Error("must not load");`))
  f.data.profiles["ui-expert"].settings = { pi: { defaultProvider: "claude-bridge", defaultModel: "only-bridge-model" } }
  configure(f)
  f.save()
  const store = bridgeStore(f)
  const sessions = path.join(store, "sessions")
  const owners = path.join(store, "session-owners")
  fs.mkdirSync(sessions, { recursive: true, mode: 0o700 })
  fs.mkdirSync(owners, { recursive: true, mode: 0o700 })
  const lib = path.join(tmp("hprof-bridge-own-"), "ownership.mjs")
  fs.writeFileSync(lib, t3OwnershipSource)
  const { createSessionPolicy } = await import(pathToFileURL(lib).href)
  const cwd = fs.realpathSync(f.caller)
  const manifest = await Effect.runPromise(loadManifest(f.file).pipe(Effect.provide(BunServices.layer)))
  const selection = await Effect.runPromise(resolveProfile(manifest, "ui-expert").pipe(Effect.provide(BunServices.layer)))
  const stamp = bridgeContextStamp({ profile: "ui-expert", variant: "claude-bridge", skills: selection.selected, module: { packageName: SUPPORTED_BRIDGE.packageName, version: SUPPORTED_BRIDGE.version, bindingVersion: SUPPORTED_BRIDGE.bindingVersion }, policy: SUPPORTED_BRIDGE.policy })
  // A Pi-shaped Bridge transcript: header, the Bridge model and thinking level it ran with, one exchange.
  const entries = (id: string) => [
    { type: "session", version: 3, id, timestamp: new Date(0).toISOString(), cwd },
    { type: "model_change", id: "e1", parentId: null, timestamp: new Date(0).toISOString(), provider: "claude-bridge", modelId: "only-bridge-model" },
    { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: new Date(0).toISOString(), thinkingLevel: "high" },
    { type: "message", id: "e3", parentId: "e2", timestamp: new Date(0).toISOString(), message: { role: "user", content: [{ type: "text", text: "synthetic" }], timestamp: 0 } }
  ]
  const source = (name: string, context?: unknown) => {
    const file = path.join(fs.realpathSync(sessions), name)
    const policy = createSessionPolicy({ sessionsDir: fs.realpathSync(sessions), ownersDir: fs.realpathSync(owners), profile: "ui-expert", variant: "claude-bridge", cwd, invocation: "synthetic", ...(context ? { context } : {}) })
    policy.adoptSessionFile(file, "new")
    policy.dispose()
    fs.writeFileSync(file, entries(name.replace(".jsonl", "")).map((e) => JSON.stringify(e)).join("\n") + "\n")
    return file
  }
  const same = source("same.jsonl", stamp)
  const unstamped = source("unstamped.jsonl")
  const stale = source("stale.jsonl", { ...stamp, components: { ...stamp.components, skills: "0".repeat(64) } })
  const before = [same, unstamped, stale].map((file) => fs.readFileSync(file, "utf8"))
  const fork = (src: string, extra: ReadonlyArray<string> = []) => ["--mode", "rpc", "--offline", "--no-extensions", "--no-tools", ...extra, "--fork", src]

  return { f, ran, sessions, owners, cwd, stamp, same, unstamped, stale, before, fork }
}

describe.skipIf(!available)("hprof t3-pi claude-bridge on installed Pi 1.4.0", () => {
  test.skipIf(!candidateAvailable)("inventory loads the actual candidate through Pi's public loader without its dev Pi peers: bound, read-only config, private state, no turn", async () => {
    const f = hostFixture()
    declare(f, managedCandidate())
    const home = listing(f.home)
    const base = listing(path.join(f.root, "base"))
    const client = rpc(f, INVENTORY)
    const models = await client.send({ type: "get_available_models" })
    expect(models.success).toBe(true)
    const providers = new Set(models.data.models.map((m: any) => m.provider))
    expect(providers.has("claude-bridge")).toBe(true)
    expect(providers.has("fakeprov")).toBe(true)
    // Bridge state went to the private invocation dir (gone after cleanup), never HOME or the base dir.
    const invocations = path.join(bridgeStore(f), "invocations")
    const [root] = fs.readdirSync(invocations)
    expect((fs.statSync(path.join(invocations, root!, "bridge")).mode & 0o777).toString(8)).toBe("700")
    const wrapper = fs.readFileSync(path.join(invocations, root!, "host", "hprof-claude-bridge.mjs"), "utf8")
    expect(wrapper).toContain('"policy":"hprof-t3-v1"')
    expect(wrapper).toContain(`"globalReadPath":${JSON.stringify(path.join(f.root, "base", "claude-bridge.json"))}`)
    expect((await client.close()).code).toBe(0)
    expect(listing(f.home)).toEqual(home)
    expect(listing(path.join(f.root, "base"))).toEqual(base)
    expect(fs.readdirSync(invocations)).toEqual([])
  }, 90_000)

  test("load-time checks fail closed on the actual loader path; metadata refusals run no module code", async () => {
    const marker = (f: HostFixture) => path.join(f.markers, "bridge-ran")
    const cases = [
      // Wrong version: refused from metadata before any code runs.
      { version: "0.9.3", source: (m: string) => `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(m)}, "1"); export const HPROF_BRIDGE_BINDING_VERSION = 1; export function createClaudeBridgeExtension() {} export default function () {}`, error: "bridge-version-unreviewed", ran: false },
      // Candidate version, no capability: the wrapper refuses at load (the default export never substitutes).
      { version: SUPPORTED_BRIDGE.version, source: () => "export default function () {}", error: "lacks the supported binding capability", ran: false },
      // Capability and factory, but no binding identity on the returned extension.
      { version: SUPPORTED_BRIDGE.version, source: () => "export const HPROF_BRIDGE_BINDING_VERSION = 1; export function createClaudeBridgeExtension() { return function () {}; }", error: "did not return the expected hprof binding", ran: false }
    ]
    for (const c of cases) {
      const f = hostFixture()
      declare(f, syntheticBridge(c.version, c.source(marker(f))))
      const r = once(f, INVENTORY)
      expect(r.code).toBe(1)
      expect(r.out).toBe("")
      expect(r.err).toContain(c.error)
      expect(fs.existsSync(marker(f))).toBe(c.ran)
      const inv = path.join(bridgeStore(f), "invocations")
      expect(fs.existsSync(inv) ? fs.readdirSync(inv) : []).toEqual([])
    }
    // Two declared Bridge packages: never both, never a guess.
    const f = hostFixture()
    const ok = `export const HPROF_BRIDGE_BINDING_VERSION = 1; export function createClaudeBridgeExtension() { const e = function () {}; e.hprofBinding = { hprofBindingVersion: 1, policy: "hprof-t3-v1", projectOverlay: false }; return e; }`
    declare(f, syntheticBridge(SUPPORTED_BRIDGE.version, ok))
    declare(f, syntheticBridge(SUPPORTED_BRIDGE.version, ok))
    expect(once(f, INVENTORY).err).toContain("exactly one declared pi-claude-bridge provider module (found 2)")
  }, 90_000)

  test("real Bridge sessions are refused before any state; extension-disabled helpers never load Bridge and never substitute an explicit claude-bridge selection", async () => {
    const f = hostFixture()
    const ran = path.join(f.markers, "bridge-ran")
    declare(f, syntheticBridge(SUPPORTED_BRIDGE.version, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(ran)}, "1"); export const HPROF_BRIDGE_BINDING_VERSION = 1; export function createClaudeBridgeExtension() { const e = function () {}; e.hprofBinding = { hprofBindingVersion: 1, policy: "hprof-t3-v1", projectOverlay: false }; return e; }`))
    const real = once(f, ["--mode", "rpc", "--extension", path.join(f.home, ".t3", "caches", "pi-t3-mcp-extension.ts")])
    expect([real.code, real.out]).toEqual([1, ""])
    expect(real.err).toContain("T3_BRIDGE_UNQUALIFIED")
    expect(real.err).toContain("managed policy settings")
    expect(fs.existsSync(path.join(f.root, "state"))).toBe(false)

    const helper = rpc(f, CAPABILITY)
    const models = await helper.send({ type: "get_available_models" })
    expect(models.data.models.some((m: any) => m.provider === "claude-bridge")).toBe(false)
    expect((await helper.close()).code).toBe(0)
    expect(fs.existsSync(ran)).toBe(false)
    const explicit = once(f, [...CAPABILITY, "--provider", "claude-bridge", "--model", "claude-opus-4-5"])
    expect([explicit.code, explicit.out]).toEqual([1, ""])
    expect(explicit.err).toContain("claude-bridge provider is not available here (extensions-disabled)")
    expect(fs.existsSync(ran)).toBe(false)
  }, 90_000)

  test("claude-bridge CLI fork: only a source with the identical current context stamp forks (target stamped); absent or changed context, including edited skill content re-resolved at launch, is refused before activation", async () => {
    const f = hostFixture()
    declare(f, syntheticBridge(SUPPORTED_BRIDGE.version, "export default function () { throw new Error('never loaded'); }"))
    const store = bridgeStore(f)
    const sessions = path.join(store, "sessions")
    const owners = path.join(store, "session-owners")
    fs.mkdirSync(sessions, { recursive: true, mode: 0o700 })
    fs.mkdirSync(owners, { recursive: true, mode: 0o700 })
    const lib = path.join(tmp("hprof-bridge-own-"), "ownership.mjs")
    fs.writeFileSync(lib, t3OwnershipSource)
    const { createSessionPolicy } = await import(pathToFileURL(lib).href)
    const cwd = fs.realpathSync(f.caller)
    const current = async () => {
      const manifest = await Effect.runPromise(loadManifest(f.file).pipe(Effect.provide(BunServices.layer)))
      const selection = await Effect.runPromise(resolveProfile(manifest, "ui-expert").pipe(Effect.provide(BunServices.layer)))
      return bridgeContextStamp({ profile: "ui-expert", variant: "claude-bridge", skills: selection.selected, module: { packageName: SUPPORTED_BRIDGE.packageName, version: SUPPORTED_BRIDGE.version, bindingVersion: SUPPORTED_BRIDGE.bindingVersion }, policy: SUPPORTED_BRIDGE.policy })
    }
    /** An owned claude-bridge-store source, recorded with `context` (or none), with a Pi-format header. */
    const source = (name: string, context?: unknown) => {
      const file = path.join(sessions, name)
      const policy = createSessionPolicy({ sessionsDir: fs.realpathSync(sessions), ownersDir: fs.realpathSync(owners), profile: "ui-expert", variant: "claude-bridge", cwd, invocation: "synthetic", ...(context ? { context } : {}) })
      policy.adoptSessionFile(path.join(fs.realpathSync(sessions), name), "new")
      policy.dispose()
      fs.writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: name.replace(".jsonl", ""), timestamp: new Date(0).toISOString(), cwd })}\n${JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: new Date(0).toISOString(), message: { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 } })}\n`)
      return path.join(fs.realpathSync(sessions), name)
    }
    const fork = (src: string) => ["--mode", "rpc", "--offline", "--no-extensions", "--no-tools", "--fork", src]
    const stamp = await current()
    const unstamped = source("unstamped.jsonl")
    const stale = source("stale.jsonl", { ...stamp, components: { ...stamp.components, module: "0".repeat(64) } })
    const same = source("same.jsonl", stamp)
    const bytes = (file: string) => fs.readFileSync(file, "utf8")
    const before = [unstamped, stale, same].map(bytes)

    const absent = once(f, fork(unstamped))
    expect([absent.code, absent.out]).toEqual([1, ""])
    expect(absent.err).toContain("T3_BRIDGE_CONTEXT_ABSENT")
    expect(absent.err).toContain("start a new ui-expert/claude-bridge session")
    const changed = once(f, fork(stale))
    expect(changed.err).toContain("T3_BRIDGE_CONTEXT_CHANGED")
    expect(changed.err).toContain("(module)")

    const client = rpc(f, fork(same))
    const target = (await client.send({ type: "get_state" })).data.sessionFile as string
    expect(target).not.toBe(same)
    expect((await client.close()).code).toBe(0)
    expect(JSON.parse(fs.readFileSync(path.join(owners, `${path.basename(target)}.json`), "utf8")).context).toEqual(stamp)

    // Skill content changes are re-resolved at the next launch: the same source is now a changed context.
    fs.appendFileSync(path.join(f.root, "managed", "gamma", "SKILL.md"), "\nedited\n")
    const edited = once(f, fork(same))
    expect(edited.err).toContain("T3_BRIDGE_CONTEXT_CHANGED")
    expect(edited.err).toContain("(skills)")
    expect([unstamped, stale, same].map(bytes)).toEqual(before)
  }, 90_000)

  test("a claude-bridge CLI fork is file-only: a Bridge-only profile default needs no provider, nothing substitutes an active model, and the context gate and explicit-selection refusal stay", async () => {
    const { f, ran, sessions, owners, cwd, stamp, same, unstamped, stale, before, fork } = await bridgeOnlyForks()
    // T3's pinned fork argv (no model flags): the owned target, no active model, no provider loaded or asked.
    const client = rpc(f, fork(same))
    const state = await client.send({ type: "get_state" })
    expect(state.success).toBe(true)
    // Pi's own "no model" placeholder (agent-core), never the Bridge model or another provider's.
    expect([state.data.model?.provider, state.data.model?.id, state.data.model?.api]).toEqual(["unknown", "unknown", "unknown"])
    const target = state.data.sessionFile as string
    expect(path.dirname(target)).toBe(fs.realpathSync(sessions))
    expect(target).not.toBe(same)
    const closed = await client.close()
    expect(closed.code, closed.stderr).toBe(0)
    // Provenance: the target carries the source's Bridge model, thinking level and history, and the same stamp.
    const forked = fs.readFileSync(target, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(forked[0]).toMatchObject({ type: "session", cwd, parentSession: same })
    expect(forked.slice(1).map((e: any) => [e.type, e.provider ?? e.thinkingLevel ?? e.message?.content?.[0]?.text])).toEqual([["model_change", "claude-bridge"], ["thinking_level_change", "high"], ["message", "synthetic"]])
    expect(JSON.parse(fs.readFileSync(path.join(owners, `${path.basename(target)}.json`), "utf8")).context).toEqual(stamp)

    // Absent or changed context is still refused before activation, and an explicit Bridge selection is refused, not substituted.
    expect(once(f, fork(unstamped)).err).toContain("T3_BRIDGE_CONTEXT_ABSENT")
    expect(once(f, fork(stale)).err).toContain("T3_BRIDGE_CONTEXT_CHANGED")
    const explicit = once(f, fork(same, ["--provider", "claude-bridge", "--model", "only-bridge-model"]))
    expect([explicit.code, explicit.out]).toEqual([1, ""])
    expect(explicit.err).toContain("claude-bridge provider is not available here (extensions-disabled)")
    expect(fs.existsSync(ran)).toBe(false)
    expect([same, unstamped, stale].map((file) => fs.readFileSync(file, "utf8"))).toEqual(before)
  }, 90_000)

  test("a file-only claude-bridge CLI fork inherits no declared custom environment: a declared synthetic provider key neither offers nor activates a model there, while other roles keep the declared name", async () => {
    // Synthetic, never a real credential; offline, no turn, no backend call.
    const key = { OPENAI_API_KEY: "synthetic-not-real" }
    const { f, ran, sessions, owners, cwd, stamp, same, unstamped, stale, before, fork } = await bridgeOnlyForks((f) => { f.data.targets.pi.env = ["OPENAI_API_KEY"] })
    const manifestBytes = fs.readFileSync(f.file, "utf8")

    // Control: a non-file-only role (capability probe, explicit selection) still receives the declared name.
    const probe = rpc(f, [...CAPABILITY, "--provider", "fakeprov", "--model", "fake-model"], key)
    const offered = await probe.send({ type: "get_available_models" })
    expect(offered.success).toBe(true)
    expect(offered.data.models.some((m: any) => m.provider === "openai")).toBe(true)
    expect((await probe.close()).code).toBe(0)

    // T3's pinned fork argv: forks file-only; nothing offered, Pi's placeholder stays the model.
    const client = rpc(f, fork(same), key)
    const state = await client.send({ type: "get_state" })
    expect(state.success, JSON.stringify(state)).toBe(true)
    expect([state.data.model?.provider, state.data.model?.id, state.data.model?.api]).toEqual(["unknown", "unknown", "unknown"])
    const models = await client.send({ type: "get_available_models" })
    expect(models.data.models).toEqual([])
    const target = state.data.sessionFile as string
    expect(path.dirname(target)).toBe(fs.realpathSync(sessions))
    const closed = await client.close()
    expect(closed.code, closed.stderr).toBe(0)
    const forked = fs.readFileSync(target, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(forked[0]).toMatchObject({ type: "session", cwd, parentSession: same })
    expect(forked.slice(1).map((e: any) => [e.type, e.provider ?? e.thinkingLevel ?? e.message?.content?.[0]?.text])).toEqual([["model_change", "claude-bridge"], ["thinking_level_change", "high"], ["message", "synthetic"]])
    expect(JSON.parse(fs.readFileSync(path.join(owners, `${path.basename(target)}.json`), "utf8")).context).toEqual(stamp)

    // The context gate and explicit-selection refusal are unchanged with the key present.
    expect(once(f, fork(unstamped), key).err).toContain("T3_BRIDGE_CONTEXT_ABSENT")
    expect(once(f, fork(stale), key).err).toContain("T3_BRIDGE_CONTEXT_CHANGED")
    const explicit = once(f, fork(same, ["--provider", "claude-bridge", "--model", "only-bridge-model"]), key)
    expect([explicit.code, explicit.out]).toEqual([1, ""])
    expect(explicit.err).toContain("claude-bridge provider is not available here (extensions-disabled)")
    expect(fs.existsSync(ran)).toBe(false)
    expect([same, unstamped, stale].map((file) => fs.readFileSync(file, "utf8"))).toEqual(before)
    expect(fs.readFileSync(f.file, "utf8")).toBe(manifestBytes)
  }, 90_000)
})
