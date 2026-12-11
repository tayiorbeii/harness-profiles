// Real installed Pi 1.4.0 runs of the generated sdk-host (synthetic base/private/project/HOME,
// PI_OFFLINE=1, no prompt sent, no provider request). Skipped when Pi 1.4.0 or node is absent.
import { BunFileSystem } from "@effect/platform-bun"
import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Result } from "effect"
import { spawn } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { describePiContext, inspectPiContext, piLaunchContribution, type PiLaunchContribution, resolvePiPolicy } from "../../../src/native/pi/context.ts"
import { PI_HOST_CONFIG_FILE, PI_HOST_FILE } from "../../../src/native/pi/context-host.ts"

const PI = path.join(os.homedir(), ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent")
const NODE = Bun.which("node")
const available = NODE !== null && fs.existsSync(path.join(PI, "dist/index.js"))
const FIXTURES = path.join(import.meta.dir, "../../fixtures/native-context")

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})
const write = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}
/** Every entry under `dir` (recursive) with file contents, so any base mutation shows up. */
const snapshot = (dir: string) =>
  Object.fromEntries((fs.readdirSync(dir, { recursive: true }) as Array<string>).sort().map((f) => {
    const full = path.join(dir, f)
    return [f, fs.lstatSync(full).isDirectory() ? "<dir>" : fs.readFileSync(full, "utf-8")]
  }))
const marker = (root: string, name: string) => `import { writeFileSync } from "node:fs";\nexport default function () { writeFileSync(${JSON.stringify(path.join(root, "markers", name))}, "1"); }\n`
const skill = (name: string) => `---\nname: ${name}\ndescription: fixture skill ${name}\n---\n# ${name}\n`

/** Synthetic base + project + selected skill; apply the contribution to a generation directory. */
const setup = async (profilePrefs: Record<string, string | ReadonlyArray<string>> = { defaultModel: "fake-private" }, providerModule?: string) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-pi-native-")))
  roots.push(root)
  const base = path.join(root, "base")
  write(path.join(base, "models.json"), JSON.stringify({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "fake-model" }, { id: "fake-private" }] } } }))
  write(path.join(base, "auth.json"), JSON.stringify({ seed: { type: "api_key", key: "fake-seed" }, "openai-codex": { type: "oauth", access: "fake-access", refresh: "fake-refresh", expires: 4102444800000 } }))
  write(path.join(base, "models-store.json"), JSON.stringify({ "openai-codex": { checkedAt: 4102444800000, lastModified: 4102444800000, models: [{ id: "cached-model", name: "Cached Model", provider: "openai-codex", api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8000, maxTokens: 1000, type: "chat" }] } }))
  write(path.join(base, "settings.json"), JSON.stringify({ defaultProvider: "fakeprov", defaultModel: "fake-model", enabledModels: ["fakeprov/fake-model", "fakeprov/fake-private", "openai-codex/cached-model"], extensions: ["../decl-ext.js"] }))
  write(path.join(base, "mcp.json"), JSON.stringify({ mcpServers: { basesrv: { command: NODE, args: ["-e", `require("fs").writeFileSync(${JSON.stringify(path.join(root, "markers", "mcp-base"))}, "1")`] } } }))
  write(path.join(base, "AGENTS.md"), "BASE_AGENTS_MARKER\n")
  write(path.join(base, "extensions", "auto.js"), marker(root, "ext-base-auto"))
  write(path.join(base, "skills", "base-skill", "SKILL.md"), skill("base-skill"))
  write(path.join(root, "decl-ext.js"), marker(root, "ext-base-decl"))
  write(path.join(base, "trust.json"), JSON.stringify({ [path.join(root, "proj")]: true }))
  write(path.join(root, "proj", ".pi", "extensions", "proj.js"), marker(root, "ext-proj"))
  // Trust-gated project settings: would switch the model if the base trust store were honoured.
  write(path.join(root, "proj", ".pi", "settings.json"), JSON.stringify({ defaultModel: "fake-model" }))
  write(path.join(root, "proj", ".pi", "SYSTEM.md"), "PROJ_SYSTEM_MARKER\n")
  write(path.join(root, "home", ".agents", "skills", "home-skill", "SKILL.md"), skill("home-skill"))
  write(path.join(root, "canonical", "alpha", "SKILL.md"), skill("alpha"))
  fs.mkdirSync(path.join(root, "markers"))

  const privateRoot = path.join(root, "state", "native")
  const providerModules = providerModule ? [{ path: path.join(root, "provider.js") }] : []
  if (providerModule) write(path.join(root, "provider.js"), providerModule)
  const policy = resolvePiPolicy({ baseAgentDir: base, package: { root: PI, node: NODE! }, providerModules })
  const facts = await Effect.runPromise(inspectPiContext(policy, {}).pipe(Effect.provide(BunFileSystem.layer)))
  const description = describePiContext(policy, facts, profilePrefs, privateRoot)
  const result = piLaunchContribution(description, { target: { executable: "pi", prefixArgs: [] }, skills: ["alpha"], profilePreferences: profilePrefs })
  if (Result.isFailure(result)) throw new Error(result.failure.message)
  const c: PiLaunchContribution = result.success
  // Minimal stand-in for the view/launch modules: generation files, skill link, private settings.
  const generation = path.join(root, "state", "generations", "g1")
  for (const g of c.generated) write(path.join(generation, g.relative), g.content)
  fs.mkdirSync(path.join(generation, "skills"))
  fs.symlinkSync(path.join(root, "canonical", "alpha"), path.join(generation, "skills", "alpha"))
  write(path.join(privateRoot, "settings.json"), JSON.stringify(c.settings))
  write(path.join(generation, "settings.json"), JSON.stringify(c.settings))
  return { root, base, privateRoot, generation, c, description }
}

/** Lines are written immediately, or `{ after, line }` after a delay (commands are handled concurrently). */
const host = (s: Awaited<ReturnType<typeof setup>>, args: Array<string>, stdinLines: Array<string | { after: number; line: string }> = [], holdMs = 2500) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const env = { PATH: process.env.PATH!, HOME: path.join(s.root, "home"), TMPDIR: os.tmpdir(), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0", ...s.c.env }
    const child = spawn(s.c.executable, [path.join(s.generation, PI_HOST_FILE), ...args], { cwd: path.join(s.root, "proj"), env, stdio: ["pipe", "pipe", "pipe"] })
    let out = ""
    let err = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (err += d))
    for (const item of stdinLines) {
      if (typeof item === "string") child.stdin.write(`${item}\n`)
      else setTimeout(() => child.stdin.write(`${item.line}\n`), item.after)
    }
    const end = setTimeout(() => child.stdin.end(), holdMs)
    const kill = setTimeout(() => child.kill("SIGKILL"), 30000)
    child.on("close", (code) => {
      clearTimeout(end)
      clearTimeout(kill)
      resolve({ code, out, err })
    })
  })

const node = (args: Array<string>, env: Record<string, string>) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(NODE!, args, { env: { PATH: process.env.PATH!, TMPDIR: os.tmpdir(), PI_OFFLINE: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    let err = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (err += d))
    child.on("close", (code) => resolve({ code, out, err }))
  })

describe.skipIf(!available)("generated Pi sdk-host on installed Pi 1.4.0", () => {
  test("RPC: private preferences, base catalog, only the selected skill, base untouched", async () => {
    const s = await setup()
    const before = snapshot(s.base)
    const r = await host(s, ["--mode", "rpc"], [
      JSON.stringify({ id: "s", type: "get_state" }),
      JSON.stringify({ id: "m", type: "get_available_models" }),
      JSON.stringify({ id: "c", type: "get_commands" })
    ])
    expect(r.code).toBe(0)
    const data = Object.fromEntries(r.out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.type === "response").map((x) => [x.id, x.data]))
    expect(`${data.s.model.provider}/${data.s.model.id}`).toBe("fakeprov/fake-private")
    expect(data.s.sessionFile.startsWith(path.join(s.privateRoot, "sessions"))).toBe(true)
    expect(data.m.models.map((m: any) => m.id)).toContain("cached-model")
    expect(s.c.settings?.enabledModels).toEqual(["fakeprov/fake-model", "fakeprov/fake-private", "openai-codex/cached-model"])
    expect(data.c.commands.map((c: any) => `${c.source}:${c.name}`)).toEqual(["skill:skill:alpha"])
    expect(fs.readdirSync(path.join(s.root, "markers"))).toEqual([])
    expect(snapshot(s.base)).toEqual(before)
    expect(fs.existsSync(path.join(s.privateRoot, "models-store.json"))).toBe(false)
  }, 60000)

  test("enabledModels restricts model cycling to the base favorites", async () => {
    const s = await setup({ defaultProvider: "openai-codex", defaultModel: "cached-model" })
    const r = await host(s, ["--mode", "rpc"], [
      { after: 250, line: JSON.stringify({ id: "state", type: "get_state" }) },
      { after: 500, line: JSON.stringify({ id: "cycle1", type: "cycle_model" }) },
      { after: 750, line: JSON.stringify({ id: "cycle2", type: "cycle_model" }) },
      { after: 1000, line: JSON.stringify({ id: "cycle3", type: "cycle_model" }) }
    ], 1500)
    expect(r.code, r.err).toBe(0)
    const responses = Object.fromEntries(r.out.split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((x) => x.type === "response").map((x) => [x.id, x.data]))
    expect(`${responses.state.model.provider}/${responses.state.model.id}`).toBe("openai-codex/cached-model")
    const favorites = new Set(["fakeprov/fake-model", "fakeprov/fake-private", "openai-codex/cached-model"])
    for (const id of ["cycle1", "cycle2", "cycle3"]) {
      const selected = responses[id]?.model
      expect(selected).toBeDefined()
      expect(favorites.has(`${selected.provider}/${selected.id}`)).toBe(true)
    }
  }, 60000)

  test("mutable UI settings persist separately while managed resources/model defaults win each startup", async () => {
    const s = await setup()
    const managed = path.join(s.privateRoot, "settings.json")
    const original = fs.readFileSync(managed, "utf8")
    const runtime = path.join(s.privateRoot, "pi-runtime/settings.json")
    write(runtime, JSON.stringify({ theme: "light", lastChangelogVersion: "1.4.0", defaultModel: "fake-model", extensions: [path.join(s.root, "decl-ext.js")], skills: [path.join(s.root, "canonical")], packages: [s.root] }))
    for (let i = 0; i < 2; i++) {
      const r = await host(s, ["--mode", "rpc"], [JSON.stringify({ id: "s", type: "get_state" }), JSON.stringify({ id: "c", type: "get_commands" })])
      expect(r.code, r.err).toBe(0)
      const responses = Object.fromEntries(r.out.split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((r) => r.type === "response").map((r) => [r.id, r.data]))
      expect(responses.s.model.id).toBe("fake-private")
      expect(responses.c.commands.filter((c: any) => c.source === "skill").map((c: any) => c.name)).toEqual(["skill:alpha"])
      expect(JSON.parse(fs.readFileSync(runtime, "utf8"))).toMatchObject({ theme: "light", lastChangelogVersion: "1.4.0", packages: [], extensions: [], skills: [] })
      expect(fs.readFileSync(managed, "utf8")).toBe(original)
      expect(fs.readdirSync(path.join(s.root, "markers"))).toEqual([])
    }
  }, 60000)

  test("print mode without a message exits 0 without a request; inventory-refused options are refused", async () => {
    const s = await setup()
    const before = snapshot(s.base)
    expect((await host(s, ["-p"], [], 50)).code).toBe(0)
    const refused = await host(s, ["--session-dir", path.join(s.base, "sessions")], [], 50)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain("pi option --session-dir is refused")
    // A forwarded local -e loads like Pi's CLI: a missing file is Pi's fatal extension error.
    const missing = await host(s, ["--extension", "/nonexistent-hprof-ext.js", "-p"], [], 50)
    expect(missing.code).toBe(1)
    expect(missing.err).toContain("nonexistent-hprof-ext.js")
    expect((await host(s, ["install", "npm:x"], [], 50)).code).toBe(2)
    expect(snapshot(s.base)).toEqual(before)
  }, 60000)

  test("host refuses a missing base auth.json without touching base", async () => {
    const s = await setup()
    fs.rmSync(path.join(s.base, "auth.json"))
    const before = snapshot(s.base)
    const missing = await host(s, ["--mode", "rpc"], [], 50)
    expect(missing.code).toBe(78)
    expect(missing.err).toContain("base auth.json is missing")
    expect(snapshot(s.base)).toEqual(before)
  }, 60000)

  test("declared provider module survives session replacement on the shared model runtime", async () => {
    const provider = `export default function (pi) {
  pi.registerProvider("extprov", { name: "Ext", baseUrl: "http://127.0.0.1:9/v1", apiKey: "fake-ext-key", api: "openai-completions",
    models: [{ type: "chat", id: "ext-model", name: "Ext", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8000, maxTokens: 1000 }] });
}\n`
    const s = await setup({ defaultProvider: "extprov", defaultModel: "ext-model", enabledModels: ["extprov/ext-model"] }, provider)
    const before = snapshot(s.base)
    const r = await host(s, ["--mode", "rpc"], [
      JSON.stringify({ id: "s1", type: "get_state" }),
      JSON.stringify({ id: "n", type: "new_session" }),
      // Delays count from spawn, and host startup alone takes ~1.5s: leave the replacement time to finish.
      { after: 4000, line: JSON.stringify({ id: "s2", type: "get_state" }) },
      { after: 4000, line: JSON.stringify({ id: "m", type: "get_available_models" }) }
    ], 6500)
    expect(r.code).toBe(0)
    const responses = Object.fromEntries(r.out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.type === "response").map((x) => [x.id, x]))
    expect(responses.n.success).toBe(true)
    expect(responses.s1.data.model.id).toBe("ext-model")
    expect(responses.s2.data.model.id).toBe("ext-model")
    expect(responses.s2.data.sessionFile).not.toBe(responses.s1.data.sessionFile)
    expect(responses.m.data.models.map((m: any) => m.id)).toContain("ext-model")
    expect(snapshot(s.base)).toEqual(before)
  }, 60000)

  test("an extension that fails to load stops the host like the Pi CLI (exit 1, reported)", async () => {
    const s = await setup({ defaultModel: "fake-private" }, "throw new Error(\"provider module broken\")\n")
    const r = await host(s, ["--mode", "rpc"], [], 50)
    expect(r.code).toBe(1)
    expect(r.err).toContain("Failed to load extension")
    expect(r.err).toContain("provider.js")
  }, 60000)

  // Cross-process lost-update twins at the real non-atomic step (native read-modify-write
  // under proper-lockfile): an ordinary-session writer holds the base lock while the host's
  // public ModelRuntime persists a credential through the generated config's paths.
  const race = async (s: Awaited<ReturnType<typeof setup>>, authDir?: string) => {
    const sig = fs.mkdtempSync(path.join(s.root, "sig-"))
    const ordinary = node([path.join(FIXTURES, "ordinary-writer.mjs"), PI, sig], { PI_CODING_AGENT_DIR: s.base, HPROF_A_WAIT_MS: "8000" })
    const t0 = Date.now()
    while (!fs.existsSync(path.join(sig, "A-locked")) && Date.now() - t0 < 10000) await Bun.sleep(10)
    const hostWrite = await node([path.join(FIXTURES, "runtime-login.mjs"), path.join(s.generation, PI_HOST_CONFIG_FILE), ...(authDir ? [authDir] : [])], { PI_CODING_AGENT_DIR: s.privateRoot })
    fs.writeFileSync(path.join(sig, "B-done"), "1")
    const a = await ordinary
    expect(hostWrite.code).toBe(0)
    expect(a.code).toBe(0)
    return { sawHostWriteWhileLocked: JSON.parse(a.out).sawBDoneWhileLocked as boolean, keys: Object.keys(JSON.parse(fs.readFileSync(path.join(s.base, "auth.json"), "utf-8"))).sort() }
  }

  test("canonical base path: host write waits for the ordinary session's lock; no lost update", async () => {
    const s = await setup()
    expect(await race(s)).toEqual({ sawHostWriteWhileLocked: false, keys: ["a", "openai", "openai-codex", "seed"] })
  }, 60000)

  test("D1b: a parent-directory alias spelling of the base shares the native lock (no lost update)", async () => {
    const s = await setup()
    // <root>/parent-alias -> <root>: <root>/parent-alias/base is the base dir under another spelling.
    fs.symlinkSync(s.root, path.join(s.root, "parent-alias"))
    expect(await race(s, path.join(s.root, "parent-alias", "base"))).toEqual({ sawHostWriteWhileLocked: false, keys: ["a", "openai", "openai-codex", "seed"] })
  }, 60000)

  test("failing twin: a per-file alias of base auth.json loses the host's update", async () => {
    const s = await setup()
    const alias = path.join(s.root, "alias")
    fs.mkdirSync(alias)
    fs.symlinkSync(path.join(s.base, "auth.json"), path.join(alias, "auth.json"))
    expect(await race(s, alias)).toEqual({ sawHostWriteWhileLocked: true, keys: ["a", "openai-codex", "seed"] })
  }, 60000)
})
