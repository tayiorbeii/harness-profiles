// D3 (E8): the generated Pi SDK host must not silently replace a requested default model.
// Public seam: `hprof run … pi strict -- --mode rpc --no-session [--model …]` on the REAL installed
// Pi 1.4.0 with a synthetic base (fake provider on a closed port, fake key). RPC get_state only:
// no prompt, no model request. Base bytes and listing must be unchanged in every case.
import { afterEach, describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { NODE, PI_RELEASE, piUnavailableReason } from "../../fixtures/mcp/pi-rpc.ts"

const main = path.resolve(import.meta.dir, "../../../src/main.ts")
const unavailable = piUnavailableReason()
if (unavailable) console.warn(`[pi-model-default] skipped: ${unavailable}`)

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})
const write = (file: string, body: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body, null, 2))
}
const snapshot = (dir: string) =>
  (fs.readdirSync(dir, { recursive: true }) as Array<string>).sort().map((f) => {
    const full = path.join(dir, f)
    return [f, fs.lstatSync(full).isDirectory() ? "<dir>" : fs.readFileSync(full, "utf8")]
  })

/** Synthetic base with two available models; `baseDefaults` and `profilePi` shape the request. */
const setup = (baseDefaults: Record<string, string>, profilePi?: Record<string, string>) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-pi-default-")))
  roots.push(root)
  const base = path.join(root, "base")
  write(path.join(base, "auth.json"), { fakeprov: { type: "api_key", key: "fake-key-not-real" } })
  write(path.join(base, "models.json"), { providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "available-fallback" }, { id: "cli-choice" }] } } })
  write(path.join(base, "models-store.json"), {})
  write(path.join(base, "settings.json"), baseDefaults)
  write(path.join(root, "skills/alpha/SKILL.md"), "---\nname: alpha\ndescription: fixture skill alpha\n---\n# alpha\n")
  fs.mkdirSync(path.join(root, "work"))
  fs.mkdirSync(path.join(root, "home"))
  write(path.join(root, "profiles.json"), {
    version: 2,
    stateRoot: path.join(root, "state"),
    sources: { authored: { root: path.join(root, "skills"), origin: "authored", owner: "user" } },
    bindings: {},
    base: ["alpha"],
    profiles: { dev: { purpose: "model defaults", cwd: path.join(root, "work"), add: [], exclude: [], ...(profilePi ? { settings: { pi: profilePi } } : {}) } },
    targets: { pi: { executable: "pi", env: [] } },
    native: { pi: { baseAgentDir: base, package: { root: PI_RELEASE, node: NODE! } } }
  })
  return { root, base, file: path.join(root, "profiles.json") }
}

/** `hprof run … -- --mode rpc --no-session [extra]`; get_state, then close stdin. */
const run = async (f: ReturnType<typeof setup>, extra: Array<string> = []) => {
  const env = { PATH: process.env.PATH!, HOME: path.join(f.root, "home"), TMPDIR: os.tmpdir() }
  const child = spawn(process.execPath, [main, "run", f.file, "dev", "pi", "strict", "--", "--mode", "rpc", "--no-session", ...extra], { cwd: os.tmpdir(), env, stdio: ["pipe", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  child.stdout.on("data", (c) => (stdout += c))
  child.stderr.on("data", (c) => (stderr += c))
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)))
  child.stdin.write(`${JSON.stringify({ id: "state", type: "get_state" })}\n`)
  let state: any
  for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(50)) {
    state = stdout.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).find((e) => e?.id === "state")
    if (state || child.exitCode !== null) break
  }
  child.stdin.end()
  const code = await exited
  return { code, stderr, model: state?.data?.model ? `${state.data.model.provider}/${state.data.model.id}` : null }
}

describe.skipIf(unavailable !== undefined)("generated Pi host: requested defaults resolve or the launch fails (E8)", () => {
  test("1: an inherited base default that does not resolve fails actionably; no fallback chosen", async () => {
    const f = setup({ defaultProvider: "fakeprov", defaultModel: "missing-model" })
    const before = snapshot(f.base)
    const r = await run(f)
    expect(r.code).not.toBe(0)
    expect(r.model).toBeNull()
    expect(r.stderr).toContain("defaultModel=missing-model (base)")
    expect(r.stderr).toContain("no fallback model was chosen")
    expect(snapshot(f.base)).toEqual(before)
  }, 60_000)

  test("2: an explicit profile settings.pi model that does not resolve fails, naming the profile origin", async () => {
    const f = setup({ defaultProvider: "fakeprov", defaultModel: "available-fallback" }, { defaultProvider: "missing-provider", defaultModel: "missing-model" })
    const before = snapshot(f.base)
    const r = await run(f)
    expect(r.code).not.toBe(0)
    expect(r.model).toBeNull()
    expect(r.stderr).toContain("defaultProvider=missing-provider (profile)")
    expect(r.stderr).toContain("no fallback model was chosen")
    expect(snapshot(f.base)).toEqual(before)
  }, 60_000)

  test("3: a valid CLI --model wins over an unresolvable default", async () => {
    const f = setup({ defaultProvider: "fakeprov", defaultModel: "missing-model" })
    const before = snapshot(f.base)
    const r = await run(f, ["--model", "fakeprov/cli-choice"])
    expect(r.model, r.stderr).toBe("fakeprov/cli-choice")
    expect(r.code).toBe(0)
    expect(snapshot(f.base)).toEqual(before)
  }, 60_000)

  test("4: no defaults at all keeps Pi's automatic selection", async () => {
    const f = setup({})
    const before = snapshot(f.base)
    const r = await run(f)
    expect(r.model, r.stderr).toBe("fakeprov/available-fallback")
    expect(r.code).toBe(0)
    expect(snapshot(f.base)).toEqual(before)
  }, 60_000)
})

describe.skipIf(unavailable !== undefined)("generated Pi host: no substitution possible", () => {
  test("5: an unusable default with no model available at all is not a substitution; Pi starts without a model", async () => {
    const f = setup({ defaultProvider: "fakeprov", defaultModel: "missing-model" })
    // Signed out: no credentials for the only provider, so Pi has nothing it could fall back to.
    write(path.join(f.base, "auth.json"), "{}")
    write(path.join(f.base, "models.json"), { providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "available-fallback" }] } } })
    const before = snapshot(f.base)
    const r = await run(f)
    expect(r.stderr).not.toContain("no fallback model was chosen")
    // Pi's own no-model state (a placeholder, not a catalog model): nothing was substituted.
    expect(r.model).not.toBe("fakeprov/available-fallback")
    expect(r.model === null || r.model.startsWith("unknown/")).toBe(true)
    expect(snapshot(f.base)).toEqual(before)
  }, 60_000)
})
