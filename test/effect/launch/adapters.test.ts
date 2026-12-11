// `run` parts of test/adapters.test.js and the native-run half of
// test/preferences.test.js #1.
import { describe, expect, test } from "bun:test"
import { Result } from "effect"
import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { checkExecutable, nativeInvocation } from "../../../src/launch/invocation.ts"
import { fixture } from "../domain/fixture.ts"
import { current } from "../views/helpers.ts"
import { native, runSync } from "./helpers.ts"

describe("adapters", () => {
  test("Claude/Codex explicit degraded root/config controls and reference-only skills", async () => {
    const f = fixture()
    for (const agent of ["claude", "codex"] as const) {
      native(f, `console.log(JSON.stringify({args:process.argv.slice(2),root:process.env.CLAUDE_CONFIG_DIR||process.env.CODEX_HOME,keys:Object.keys(process.env)}));`, agent)
      expect(runSync(["run", f.file, "dev", agent, "strict", "--"]).stderr).toMatch(/strict selection unsupported/)
      const r = runSync(["run", f.file, "dev", agent, "degraded", "--", ...(agent === "claude" ? ["--print"] : ["exec", "--json"]), "literal & ; $()"])
      expect(r.status).toBe(0)
      const observed = JSON.parse(r.stdout)
      expect(observed.args.at(-1)).toBe("literal & ; $()")
      expect(observed.root).toBe(path.join(path.dirname((await current(f)).privateRoot), "..", agent, "native"))
      expect(observed.keys).not.toContain("PI_OFFLINE")
      expect(observed.args.some((a: string) => a.includes("not a security boundary"))).toBe(true)
      if (agent === "claude") { expect(observed.args).toContain("--settings"); expect(observed.args).toContain("--setting-sources") }
      else expect(observed.args).toContain("-c")
      const bad = runSync(["run", f.file, "dev", agent, "degraded", "--", agent === "claude" ? "--settings" : "--config", "injected"])
      expect(bad.status).toBe(1); expect(bad.stderr).toMatch(/LAUNCH_FLAG_REFUSED/)
    }
  }, 30_000)

  test("unsupported adapters cannot run", () => {
    const f = fixture(); native(f, "process.exit(0)", "hermes")
    expect(runSync(["run", f.file, "dev", "hermes", "degraded", "--"]).stderr).toMatch(/launch unsupported/)
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("Windows launcher contract uses literal arrays and rejects cmd/bat shims rather than shell", async () => {
    const f = fixture(); const p = await current(f)
    const args = ["--print", 'a b & %PATH% ! $() "quoted"']
    const unix = Result.getOrThrow(nativeInvocation(p, "/generation with spaces", args, "linux"))
    const win = Result.getOrThrow(nativeInvocation(p, "C:\\generation with spaces", args, "win32"))
    expect(win.args.at(-1)).toBe(args.at(-1)); expect(unix.args.at(-1)).toBe(args.at(-1))
    expect(win.args).toContain("C:\\generation with spaces\\skills\\alpha")
    expect(unix.args).toContain("/generation with spaces/skills/alpha")
    for (const executable of ["pi.cmd", "pi.bat", "PI.CMD"]) {
      const refused = nativeInvocation({ ...p, executable }, "C:\\gen", [], "win32")
      expect(Result.isFailure(refused) && refused.failure.message).toMatch(/shell shim.*node\.exe/)
    }
    expect(Result.isSuccess(nativeInvocation({ ...p, executable: "pi.cmd" }, "/gen", [], "linux"))).toBe(true)
  })

  test("shim refusal names only the shim file, never its directory", () => {
    const refused = checkExecutable("C:\\Users\\someone\\AppData\\Roaming\\npm\\codex.cmd", "win32")
    if (Result.isSuccess(refused)) throw new Error("expected refusal")
    expect(refused.failure.code).toBe("LAUNCH_SHELL_SHIM")
    expect(refused.failure.message).toContain("codex.cmd")
    expect(refused.failure.message).not.toContain("someone")
    expect(Result.isSuccess(checkExecutable("C:\\tools\\codex.exe", "win32"))).toBe(true)
  })

  // Only Windows proves the premise: Node/Bun refuse to spawn a .cmd without a shell
  // (CVE-2024-27980), which is why hprof refuses shims instead of spawning them.
  test.skipIf(process.platform !== "win32")("Windows: a .cmd shim cannot be spawned without a shell, and hprof refuses it first", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hprof-shim-"))
    try {
      const shim = path.join(dir, "codex.cmd")
      fs.writeFileSync(shim, "@echo off\r\necho hprof-shim\r\n")
      const direct = spawnSync(shim, ["--version"], { shell: false, encoding: "utf8" })
      expect(direct.stdout ?? "").not.toContain("hprof-shim")
      expect((direct.error as NodeJS.ErrnoException | undefined)?.code).toBe("EINVAL")
      expect(Result.isFailure(checkExecutable(shim, process.platform))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("Pi preferences reach the native child (preferences #1, run half)", () => {
  test("two profiles launch distinct declared preferences without changing curation or ordinary settings", () => {
    const f = fixture()
    f.data.profiles.dev.settings = { pi: { defaultProvider: "anthropic", defaultModel: "fixture-model-a", defaultThinkingLevel: "low", quietStartup: false } }
    f.data.profiles.other = structuredClone(f.data.profiles.dev)
    f.data.profiles.other.settings.pi = { defaultProvider: "openai", defaultModel: "fixture-model-b", defaultThinkingLevel: "high", quietStartup: "header" }
    native(f, "const fs=await import('node:fs');const path=await import('node:path');console.log(JSON.stringify({root:process.env.PI_CODING_AGENT_DIR,settings:JSON.parse(fs.readFileSync(path.join(process.env.PI_CODING_AGENT_DIR,'settings.json'),'utf8')),args:process.argv.slice(2)}));")
    const ordinary = path.join(f.root, "work/.pi/settings.json"); fs.mkdirSync(path.dirname(ordinary), { recursive: true })
    fs.writeFileSync(ordinary, '{"quietStartup":true}'); const original = fs.readFileSync(ordinary)
    const roots = new Set<string>()
    for (const id of ["dev", "other"]) {
      const r = runSync(["run", f.file, id, "pi", "strict", "--"]); expect(r.status).toBe(0)
      const observed = JSON.parse(r.stdout)
      roots.add(observed.root)
      for (const [key, value] of Object.entries(f.data.profiles[id].settings.pi)) expect(observed.settings[key]).toEqual(value)
      expect(observed.settings.skills).toEqual([]); expect(observed.settings.packages).toEqual([]); expect(observed.settings.defaultProjectTrust).toBe("never")
      expect(observed.args).toContain("--no-skills"); expect(observed.args).toContain("--no-approve")
    }
    expect(roots.size).toBe(2)
    expect(fs.readFileSync(ordinary)).toEqual(original)
  }, 20_000)
})
