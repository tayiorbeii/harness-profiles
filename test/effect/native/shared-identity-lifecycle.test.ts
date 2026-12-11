// Phase 2 (crit 3/6) at the route level: a v2 shared-identity profile runs through `hprof run`
// (generated SDK host, REAL Pi 1.4.0, RPC, synthetic base, PI_OFFLINE, no model request) while the
// BASE auth.json is (a) rewritten in place by an ordinary-session writer, (b) replaced by rename
// (rotation) or (c) deleted (logout). Observed through the live session (`set_model` runs Pi's
// checkAuth, which re-reads auth.json), the base/private dirs, a subsequent launch and `hprof
// remove`. Effects are recorded in docs/implementation/effect-rewrite/shared-identity-lifecycle.md.
import { afterEach, describe, expect, test } from "bun:test"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { NODE, PI_RELEASE, piUnavailableReason } from "../../fixtures/mcp/pi-rpc.ts"

const repo = path.resolve(import.meta.dir, "../../..")
const main = path.join(repo, "src/main.ts")
const NATIVE_FIXTURES = path.join(repo, "test/fixtures/native-context")
const unavailable = piUnavailableReason()
if (unavailable) console.warn(`[shared-identity-lifecycle] skipped: ${unavailable}`)

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})
const write = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}
const listing = (dir: string) => (fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as Array<string>).sort() : [])
const authKeys = (base: string) => Object.keys(JSON.parse(fs.readFileSync(path.join(base, "auth.json"), "utf8"))).sort()
const skill = (name: string) => `---\nname: ${name}\ndescription: fixture skill ${name}\n---\n# ${name}\n`

const setup = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-lifecycle-")))
  roots.push(root)
  const base = path.join(root, "base")
  // The provider has NO apiKey in models.json: availability depends on auth.json alone.
  write(path.join(base, "auth.json"), JSON.stringify({ fakeprov: { type: "api_key", key: "fake-key-1" } }, null, 2))
  write(path.join(base, "models.json"), JSON.stringify({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "fake-model" }] } } }))
  write(path.join(base, "settings.json"), JSON.stringify({ defaultProvider: "fakeprov", defaultModel: "fake-model" }))
  write(path.join(root, "skills", "alpha", "SKILL.md"), skill("alpha"))
  fs.mkdirSync(path.join(root, "work"))
  fs.mkdirSync(path.join(root, "home"))
  const manifest = {
    version: 2,
    stateRoot: path.join(root, "state"),
    sources: { authored: { root: path.join(root, "skills"), origin: "authored", owner: "user" } },
    bindings: {},
    base: ["alpha"],
    profiles: { dev: { purpose: "Lifecycle", cwd: path.join(root, "work"), add: [], exclude: [] } },
    targets: { pi: { executable: "pi", env: [] } },
    native: { pi: { baseAgentDir: base, package: { root: PI_RELEASE, node: NODE! } } }
  }
  const file = path.join(root, "profiles.json")
  write(file, JSON.stringify(manifest, null, 2))
  const profileDir = path.join(root, "state", "profiles", "dev", "pi")
  return { root, base, file, profileDir, privateDir: path.join(profileDir, "native"), env: { PATH: process.env.PATH!, HOME: path.join(root, "home"), TMPDIR: os.tmpdir() } }
}
type World = ReturnType<typeof setup>

/** One live `hprof run ... -- --mode rpc --no-session` session with request/response helpers. */
const session = (w: World) => {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [main, "run", w.file, "dev", "pi", "strict", "--", "--mode", "rpc", "--no-session"], { cwd: os.tmpdir(), env: w.env, stdio: ["pipe", "pipe", "pipe"] })
  const events: Array<any> = []
  let stderr = ""
  let buffer = ""
  let exit: { code: number | null; signal: string | null } | undefined
  let seq = 0
  child.once("exit", (code, signal) => (exit = { code, signal }))
  child.stderr.on("data", (c) => (stderr += c))
  child.stdout.on("data", (c) => {
    buffer += c
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i).trim()
      buffer = buffer.slice(i + 1)
      if (line) events.push(JSON.parse(line))
    }
  })
  const request = async (command: Record<string, unknown>, ms = 20_000) => {
    const id = `r${++seq}`
    child.stdin.write(`${JSON.stringify({ ...command, id })}\n`)
    for (const end = Date.now() + ms; Date.now() < end && exit === undefined; await Bun.sleep(25)) {
      const hit = events.find((e) => e.type === "response" && e.id === id)
      if (hit) return hit
    }
    throw new Error(`no response to ${String(command.type)}; stderr: ${stderr.slice(-400)}`)
  }
  /** Live auth check through Pi's own checkAuth (re-reads the base auth.json). */
  const seesCredential = async () => {
    const r = await request({ type: "set_model", provider: "fakeprov", modelId: "fake-model" })
    // "No API key": the model is known but its credential is gone now (live re-read).
    // "Model not found": the startup snapshot had no credentialed provider at all.
    return r.success === true ? "credential" : String(r.error).includes("No API key") ? "no-credential" : String(r.error).includes("Model not found") ? "unavailable" : `error: ${r.error}`
  }
  const stop = async () => {
    child.kill("SIGTERM")
    for (const end = Date.now() + 15_000; exit === undefined && Date.now() < end;) await Bun.sleep(25)
    return { exit, stderr }
  }
  return { request, seesCredential, stop, stderr: () => stderr }
}

const generationConfig = (w: World) => {
  const gens = path.join(w.profileDir, "generations")
  const dirs = fs.readdirSync(gens).map((d) => path.join(gens, d)).filter((d) => fs.existsSync(path.join(d, "hprof-pi-host.json")))
  expect(dirs.length).toBe(1)
  return path.join(dirs[0]!, "hprof-pi-host.json")
}
const node = (args: Array<string>, env: Record<string, string>) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(NODE!, args, { env: { PATH: process.env.PATH!, TMPDIR: os.tmpdir(), PI_OFFLINE: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    let err = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (err += d))
    child.on("close", (code) => resolve({ code, out, err }))
  })
const hprof = (w: World, ...args: Array<string>) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { cwd: os.tmpdir(), env: w.env, stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
/** After the session: no private credential copy; remove leaves the base exactly as it was. */
const removeLeavesBase = (w: World) => {
  expect(fs.existsSync(path.join(w.privateDir, "auth.json"))).toBe(false)
  const before = listing(w.base).map((f) => [f, fs.lstatSync(path.join(w.base, f)).isDirectory() ? "<dir>" : fs.readFileSync(path.join(w.base, f), "utf8")])
  const removed = hprof(w, "remove", w.file, "dev", "pi")
  expect(removed.status, removed.stderr).toBe(0)
  const after = listing(w.base).map((f) => [f, fs.lstatSync(path.join(w.base, f)).isDirectory() ? "<dir>" : fs.readFileSync(path.join(w.base, f), "utf8")])
  expect(after).toEqual(before)
}

describe.skipIf(unavailable !== undefined)("shared identity lifecycle on a live sdk-host profile (real Pi 1.4.0)", () => {
  test("(a) in-place rewrite by an ordinary session: no lost update via the native lock; live and next launch see it; no copy", async () => {
    const w = setup()
    const s = session(w)
    expect(await s.seesCredential()).toBe("credential")
    // Ordinary-session writer (installed backend, default path) holds the base lock while the
    // profile side persists through the generated host config's paths (public ModelRuntime).
    const sig = fs.mkdtempSync(path.join(w.root, "sig-"))
    const ordinary = node([path.join(NATIVE_FIXTURES, "ordinary-writer.mjs"), PI_RELEASE, sig], { PI_CODING_AGENT_DIR: w.base, HPROF_A_WAIT_MS: "8000" })
    for (const end = Date.now() + 10_000; !fs.existsSync(path.join(sig, "A-locked")) && Date.now() < end;) await Bun.sleep(10)
    const hostWrite = await node([path.join(NATIVE_FIXTURES, "runtime-login.mjs"), generationConfig(w)], { PI_CODING_AGENT_DIR: w.privateDir })
    fs.writeFileSync(path.join(sig, "B-done"), "1")
    const a = await ordinary
    expect([hostWrite.code, a.code]).toEqual([0, 0])
    expect(JSON.parse(a.out).sawBDoneWhileLocked).toBe(false) // the profile write waited for the lock
    expect(authKeys(w.base)).toEqual(["a", "fakeprov", "openai"]) // no lost update
    expect(await s.seesCredential()).toBe("credential")
    const ended = await s.stop()
    expect(ended.exit).toBeDefined()
    expect(fs.existsSync(path.join(w.profileDir, ".lock"))).toBe(false)
    // A subsequent launch reads the same (updated) base file.
    const next = session(w)
    expect(await next.seesCredential()).toBe("credential")
    await next.stop()
    expect(authKeys(w.base)).toEqual(["a", "fakeprov", "openai"])
    removeLeavesBase(w)
  }, 120_000)

  test("(b) rotation by rename is visible to the live profile both ways; the profile keeps no copy", async () => {
    const w = setup()
    const s = session(w)
    expect(await s.seesCredential()).toBe("credential")
    const rotate = (data: unknown) => {
      const tmp = path.join(w.base, "auth.json.rotate")
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
      fs.renameSync(tmp, path.join(w.base, "auth.json"))
    }
    const inodeBefore = fs.statSync(path.join(w.base, "auth.json")).ino
    rotate({ otherprov: { type: "api_key", key: "fake-other" } })
    expect(fs.statSync(path.join(w.base, "auth.json")).ino).not.toBe(inodeBefore)
    expect(await s.seesCredential()).toBe("no-credential") // live session re-read the rotated file
    rotate({ fakeprov: { type: "api_key", key: "fake-key-2" } })
    expect(await s.seesCredential()).toBe("credential")
    await s.stop()
    expect(authKeys(w.base)).toEqual(["fakeprov"])
    const next = session(w)
    expect(await next.seesCredential()).toBe("credential")
    await next.stop()
    removeLeavesBase(w)
  }, 120_000)

  test("(c) logout (delete): live profile loses the credential; live Pi (not hprof) recreates an empty file; hprof refuses the missing file and never repairs it", async () => {
    const w = setup()
    const s = session(w)
    expect(await s.seesCredential()).toBe("credential")
    fs.rmSync(path.join(w.base, "auth.json"))
    expect(await s.seesCredential()).toBe("no-credential")
    // Native Pi 1.4.0 behaviour: its locked read (FileAuthStorageBackend.ensureFileExists) recreates
    // an empty base auth.json inside the running session. Same for any ordinary session on the base.
    expect(JSON.parse(fs.readFileSync(path.join(w.base, "auth.json"), "utf8"))).toEqual({})
    await s.stop()

    // Next launch on the natively recreated EMPTY file: the profile starts but has no credential.
    const empty = session(w)
    expect(await empty.seesCredential()).toBe("unavailable")
    expect((await empty.request({ type: "get_available_models" })).data.models).toEqual([])
    await empty.stop()
    expect(JSON.parse(fs.readFileSync(path.join(w.base, "auth.json"), "utf8"))).toEqual({})

    // With the file actually absent, hprof refuses before any mutation and never recreates it.
    fs.rmSync(path.join(w.base, "auth.json"))
    const before = listing(w.base)
    const refused = hprof(w, "run", w.file, "dev", "pi", "strict", "--", "--mode", "rpc", "--no-session")
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe("")
    expect(refused.stderr).toContain("error[PI_BASE_AUTH_MISSING]")
    expect(listing(w.base)).toEqual(before)
    expect(fs.existsSync(path.join(w.base, "auth.json"))).toBe(false)
    removeLeavesBase(w)
    expect(fs.existsSync(path.join(w.base, "auth.json"))).toBe(false)
  }, 120_000)
})

if (unavailable !== undefined) test.skip(`shared identity lifecycle skipped: ${unavailable}`, () => {})
