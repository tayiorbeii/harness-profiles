import { describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { namedArguments } from "../../../src/cli/app.ts"
import { fixture } from "../domain/fixture.ts"
import { main, native } from "../launch/helpers.ts"

const cli = (f: ReturnType<typeof fixture>, args: string[], cwd = f.root, config = path.join(f.root, "registered.json")) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { cwd, env: { ...process.env, HPROF_CONFIG: config }, stdout: "pipe", stderr: "pipe" })
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }
}
const proposal = (f: ReturnType<typeof fixture>, data: any) => {
  const file = path.join(f.root, "proposal.json"); fs.writeFileSync(file, JSON.stringify(data)); return file
}
const preview = (f: ReturnType<typeof fixture>, p: string) => {
  const r = cli(f, ["configure", f.file, "--proposal", p, "--json"])
  expect(r.code, r.err).toBe(0); return JSON.parse(r.out)
}

describe("assistant-driven profiles", () => {
  test("discovery deduplicates canonical links, reports conflicting names and invalid entries without mutation", () => {
    const f = fixture()
    const root = path.join(f.root, "discovery"); fs.mkdirSync(root)
    fs.symlinkSync(path.join(f.root, "authored/alpha"), path.join(root, "one"), "dir")
    fs.symlinkSync(path.join(f.root, "authored/alpha"), path.join(root, "two"), "dir")
    f.skill("discovery/other", "alpha")
    fs.symlinkSync(path.join(f.root, "missing"), path.join(root, "broken"))
    const r = cli(f, ["discover", "--only-supplied", "--root", root, "--json"])
    expect(r.code, r.err).toBe(0)
    const report = JSON.parse(r.out)
    expect(report.skills).toHaveLength(2)
    expect(report.skills.find((s: any) => s.path === path.join(f.root, "authored", "alpha")).references).toHaveLength(2)
    expect(report.ambiguous).toEqual(["alpha"])
    expect(report.issues).toHaveLength(1)
    expect(fs.readlinkSync(path.join(root, "one"))).toBe(path.join(f.root, "authored/alpha"))
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("preview is mandatory, creation/edit/deletion preserve canonical bytes and other profiles; stale skills refuse", () => {
    const f = fixture()
    const original = fs.readFileSync(f.file, "utf8")
    const data = structuredClone(f.data)
    data.profiles["ui-expert"] = { purpose: "UI review", cwd: ".", add: ["alpha"], exclude: ["beta"], aliases: ["ui-review"], agents: { pi: "strict" } }
    const p = proposal(f, data)
    const first = preview(f, p)
    expect(first.profiles.find((p: any) => p.id === "ui-expert").action).toBe("create")
    expect(fs.readFileSync(f.file, "utf8")).toBe(original)
    expect(cli(f, ["configure", f.file, "--proposal", p, "--apply"]).code).toBe(1)
    const body = path.join(f.root, "authored/alpha/SKILL.md")
    fs.appendFileSync(body, "changed\n")
    const stale = cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", first.previewId])
    expect(stale.err).toContain("CONFIG_PREVIEW_REQUIRED")
    const fresh = preview(f, p)
    expect(cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", fresh.previewId]).code).toBe(0)
    expect(preview(f, p).profiles.every((p: any) => p.action === "unchanged")).toBe(true)
    const canonical = fs.readFileSync(body)
    data.profiles["ui-expert"].settings = { pi: { defaultModel: "provider/vendor/model" } }
    let edited = preview(f, proposal(f, data))
    expect(edited.profiles.find((p: any) => p.id === "ui-expert").action).toBe("edit")
    expect(cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", edited.previewId]).code).toBe(0)
    delete data.profiles["ui-expert"]
    edited = preview(f, proposal(f, data))
    expect(cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", edited.previewId]).code).toBe(0)
    expect(fs.readFileSync(body)).toEqual(canonical)
    expect(JSON.parse(fs.readFileSync(f.file, "utf8")).profiles.dev).toEqual(f.data.profiles.dev)
  })

  test("configure registers short launches in the approved transaction by default", () => {
    const f = fixture()
    native(f, `console.log(JSON.stringify({cwd:process.cwd(),argv:process.argv.slice(2)}))`)
    const data = structuredClone(f.data)
    data.profiles.dev.cwd = "."
    data.profiles.dev.aliases = ["ui"]
    data.profiles.dev.agents = { pi: "strict" }
    const p = proposal(f, data)
    const first = preview(f, p)
    const registration = path.join(f.root, "registered.json")
    expect(first.registration).toMatchObject({ file: registration, action: "register", registered: false })
    expect(first.diff.some((change: any) => change.file === registration)).toBe(true)
    expect(fs.existsSync(registration)).toBe(false)
    const applied = cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", first.previewId, "--json"])
    expect(applied.code, applied.err).toBe(0)
    expect(JSON.parse(applied.out).registration.registered).toBe(true)
    expect(JSON.parse(fs.readFileSync(registration, "utf8"))).toEqual({ version: 1, manifest: f.file })
    const launch = cli(f, ["ui", "pi", "--model", "provider/vendor/model"], path.join(f.root, "work"))
    expect(launch.code, launch.err).toBe(0)
    expect(JSON.parse(launch.out)).toMatchObject({ cwd: path.join(f.root, "work") })
    expect(JSON.parse(launch.out).argv.slice(-2)).toEqual(["--model", "provider/vendor/model"])
    const again = preview(f, p)
    expect(again.registration).toMatchObject({ action: "unchanged", registered: true })
    const repeated = cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", again.previewId, "--json"])
    expect(repeated.code, repeated.err).toBe(0)
    expect(JSON.parse(repeated.out).unchanged).toBe(true)
  })

  test("configure creates missing registration parents only after approval", () => {
    const f = fixture()
    const config = path.join(f.root, "config", "hprof", "default.json")
    const p = proposal(f, f.data)
    const args = ["configure", f.file, "--proposal", p, "--json"]
    const first = cli(f, args, f.root, config)
    expect(first.code, first.err).toBe(0)
    expect(fs.existsSync(path.dirname(config))).toBe(false)
    const applied = cli(f, [...args, "--apply", "--expect", JSON.parse(first.out).previewId], f.root, config)
    expect(applied.code, applied.err).toBe(0)
    expect(JSON.parse(fs.readFileSync(config, "utf8"))).toEqual({ version: 1, manifest: f.file })
  })

  test("configure --no-register saves profiles without changing the launch default", () => {
    const f = fixture()
    const p = proposal(f, { ...f.data, base: ["alpha"] })
    const args = ["configure", f.file, "--proposal", p, "--no-register", "--json"]
    const first = cli(f, args)
    expect(first.code, first.err).toBe(0)
    const report = JSON.parse(first.out)
    expect(report.registration).toBeUndefined()
    const applied = cli(f, [...args, "--apply", "--expect", report.previewId])
    expect(applied.code, applied.err).toBe(0)
    expect(JSON.parse(fs.readFileSync(f.file, "utf8")).base).toEqual(["alpha"])
    expect(fs.existsSync(path.join(f.root, "registered.json"))).toBe(false)
  })

  test("configure preserves another registered configuration", () => {
    const f = fixture()
    const registration = path.join(f.root, "registered.json")
    const other = JSON.stringify({ version: 1, manifest: path.join(f.root, "other.json") })
    fs.writeFileSync(registration, other)
    const p = proposal(f, { ...f.data, base: ["alpha"] })
    const report = preview(f, p)
    expect(report.registration).toMatchObject({ action: "preserved", registered: false })
    expect(report.diff.some((change: any) => change.file === registration)).toBe(false)
    const applied = cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", report.previewId])
    expect(applied.code, applied.err).toBe(0)
    expect(fs.readFileSync(registration, "utf8")).toBe(other)
  })

  test("a registration changed after configure preview invalidates approval before any write", () => {
    const f = fixture()
    const original = fs.readFileSync(f.file, "utf8")
    const p = proposal(f, { ...f.data, base: ["alpha"] })
    const report = preview(f, p)
    const registration = path.join(f.root, "registered.json")
    const other = JSON.stringify({ version: 1, manifest: path.join(f.root, "other.json") })
    fs.writeFileSync(registration, other)
    const applied = cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", report.previewId])
    expect(applied.err).toContain("CONFIG_PREVIEW_REQUIRED")
    expect(fs.readFileSync(f.file, "utf8")).toBe(original)
    expect(fs.readFileSync(registration, "utf8")).toBe(other)
  })

  test("registration rejects a noncanonical parent in preview and reports existing state", () => {
    const f = fixture()
    const alias = path.join(f.root, "alias")
    fs.symlinkSync(f.root, alias, "dir")
    const run = (config: string, ...args: string[]) => Bun.spawnSync([process.execPath, main, "register", f.file, "--json", ...args], {
      cwd: f.root, env: { ...process.env, HPROF_CONFIG: config }, stdout: "pipe", stderr: "pipe"
    })
    const config = path.join(f.root, "new", "default.json")
    const refused = run(path.join(alias, "new", "default.json"))
    expect(refused.exitCode).not.toBe(0)
    expect(refused.stderr.toString()).toContain("CONFIG_UNSAFE_PATH")
    expect(fs.existsSync(path.dirname(config))).toBe(false)
    const first = JSON.parse(run(config).stdout.toString())
    expect(first).toMatchObject({ registered: false, applied: false, unchanged: false })
    expect(JSON.parse(run(config, "--apply", "--expect", first.previewId).stdout.toString())).toMatchObject({ registered: true, applied: true, unchanged: false })
    const again = JSON.parse(run(config).stdout.toString())
    expect(again).toMatchObject({ registered: true, applied: false, unchanged: true })
    expect(JSON.parse(run(config, "--apply", "--expect", again.previewId).stdout.toString())).toMatchObject({ registered: true, applied: false, unchanged: true })
  })

  test("new shared configurations declare every implemented harness; legacy initialization is unchanged", () => {
    const f = fixture()
    for (const shared of [false, true]) {
      const file = path.join(f.root, shared ? "shared.json" : "isolated.json")
      const r = cli(f, ["init", file, path.join(f.root, "new-state"), ".", ...(shared ? ["--shared"] : []), "--json"])
      expect(r.code, r.err).toBe(0)
      const data = JSON.parse(r.out)
      expect(Object.keys(data.targets).sort()).toEqual(shared ? ["claude", "codex", "omp", "pi"] : ["pi"])
      expect(data.profiles.default.agents).toBeUndefined()
      for (const [agent, target] of Object.entries(data.targets)) expect(target).toEqual({ executable: agent, env: [] })
      expect(fs.existsSync(path.join(f.root, "registered.json"))).toBe(shared)
    }
  })

  test("first shared init registers both spellings of the default launch", () => {
    const f = fixture()
    const file = path.join(f.root, "new.json")
    const config = path.join(f.root, "config", "hprof", "default.json")
    const init = ["init", file, path.join(f.root, "new-state"), ".", "--shared"]
    const created = cli(f, init, f.root, config)
    expect(created.code, created.err).toBe(0)
    expect(created.out).toContain("hprof pi")
    expect(JSON.parse(fs.readFileSync(config, "utf8"))).toEqual({ version: 1, manifest: file })
    const mock = native(f, `console.log(JSON.stringify({cwd:process.cwd(),argv:process.argv.slice(2)}))`)
    const data = JSON.parse(fs.readFileSync(file, "utf8"))
    data.targets.pi = { executable: process.execPath, prefixArgs: [mock], env: [] }
    data.native = { pi: { identity: "isolated" } }
    fs.writeFileSync(file, JSON.stringify(data))
    const flags = ["--model", "provider/vendor/model", "--", "--print", "prompt"]
    const cwd = path.join(f.root, "work")
    const short = cli(f, ["pi", ...flags], cwd, config)
    const explicit = cli(f, ["default", "pi", ...flags], cwd, config)
    expect(short.code, short.err).toBe(0)
    expect(explicit.code, explicit.err).toBe(0)
    expect(JSON.parse(short.out)).toEqual(JSON.parse(explicit.out))
    expect(JSON.parse(short.out)).toMatchObject({ cwd })
    expect(JSON.parse(short.out).argv.slice(-4)).toEqual(flags.filter((flag) => flag !== "--"))
    expect(cli(f, init, f.root, config).err).toContain("INIT_EXISTS")
    expect(JSON.parse(fs.readFileSync(config, "utf8"))).toEqual({ version: 1, manifest: file })
  })

  test("shared init preserves another registration and offers a manifest-only opt-out", () => {
    const f = fixture()
    const config = path.join(f.root, "registered.json")
    const bytes = JSON.stringify({ version: 1, manifest: f.file })
    fs.writeFileSync(config, bytes)
    const args = ["init", path.join(f.root, "shared.json"), path.join(f.root, "new-state"), ".", "--shared"]
    const created = cli(f, args)
    expect(created.code, created.err).toBe(0)
    expect(fs.readFileSync(config, "utf8")).toBe(bytes)
    const unregistered = path.join(f.root, "other-config", "default.json")
    args[1] = path.join(f.root, "unregistered.json")
    const optedOut = cli(f, [...args, "--no-register"], f.root, unregistered)
    expect(optedOut.code, optedOut.err).toBe(0)
    expect(fs.existsSync(path.dirname(unregistered))).toBe(false)
  })

  test("concurrent shared inits publish exactly one complete default registration", async () => {
    const f = fixture()
    const config = path.join(f.root, "config", "default.json")
    const files = [path.join(f.root, "one.json"), path.join(f.root, "two.json")]
    const outcomes = await Promise.all(files.map(async (file) => {
      const child = Bun.spawn([process.execPath, main, "init", file, `${file}-state`, ".", "--shared"], {
        cwd: f.root, env: { ...process.env, HPROF_CONFIG: config }, stdout: "pipe", stderr: "pipe"
      })
      const [code, out, err] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
      expect(code, err).toBe(0)
      return { file, out }
    }))
    const registered = outcomes.filter(({ out }) => out.includes("Registered the default profile."))
    expect(registered).toHaveLength(1)
    expect(JSON.parse(fs.readFileSync(config, "utf8"))).toEqual({ version: 1, manifest: registered[0]!.file })
    expect(fs.readdirSync(path.dirname(config))).toEqual([path.basename(config)])
  })

  test("agent shortcuts keep named profiles, global bindings, and native flags distinct", () => {
    for (const agent of ["pi", "claude", "codex", "omp"]) {
      expect(namedArguments([agent])).toEqual(["launch", "default", agent])
    }
    expect(namedArguments(["pi", "claude"])).toEqual(["launch", "pi", "claude"])
    expect(namedArguments(["--bindings", "machine.local.json", "codex", "--", "exec"]))
      .toEqual(["--bindings", "machine.local.json", "launch", "default", "codex", "--", "exec"])
  })

  for (const agent of ["pi", "claude", "codex"]) {
    test(`a harness-independent profile launches ${agent} by name without approval flags`, () => {
      const f = fixture()
      native(f, `console.log(JSON.stringify({cwd:process.cwd(),argv:process.argv.slice(2)}))`, agent)
      const p = proposal(f, f.data)
      const report = preview(f, p)
      const target = report.profiles[0].targets.find((row: any) => row.agent === agent)
      expect(target).toMatchObject({ enabled: true, consentRequired: false })
      const saved = cli(f, ["configure", f.file, "--proposal", p, "--apply", "--expect", report.previewId])
      expect(saved.code, saved.err).toBe(0)
      const launched = cli(f, ["dev", agent])
      expect(launched.code, launched.err).toBe(0)
      expect(JSON.parse(launched.out).cwd).toBe(path.join(f.root, "work"))
      if (agent === "pi") expect(launched.err).not.toContain("CURATION_LIMITED")
      else expect(launched.err).toContain("CURATION_LIMITED")
    })
  }

  test("an explicitly restricted profile still refuses omitted or unsupported strict harnesses", () => {
    const f = fixture()
    native(f, "console.log('must not launch')", "claude")
    f.data.profiles.dev.agents = { pi: "strict" }; f.save()
    const report = JSON.parse(cli(f, ["register", f.file, "--json"]).out)
    expect(cli(f, ["register", f.file, "--apply", "--expect", report.previewId]).code).toBe(0)
    expect(cli(f, ["dev", "claude"]).err).toContain("PROFILE_AGENT_DISABLED")
    f.data.profiles.dev.agents.claude = "strict"; f.save()
    expect(cli(f, ["dev", "claude"]).err).toContain("PLAN_STRICT_UNSUPPORTED")
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("registered name and alias launch from another directory with a literal slash-containing model", () => {
    const f = fixture()
    native(f, `console.log(JSON.stringify({cwd:process.cwd(),argv:process.argv.slice(2)}))`)
    f.data.profiles.dev.cwd = "."
    f.data.profiles.dev.aliases = ["ui-review"]
    f.data.profiles.dev.agents = { pi: "strict" }
    f.save()
    const r = cli(f, ["register", f.file, "--json"])
    expect(r.code, r.err).toBe(0)
    expect(fs.existsSync(path.join(f.root, "registered.json"))).toBe(false)
    const id = JSON.parse(r.out).previewId
    expect(cli(f, ["register", f.file, "--apply", "--expect", id]).code).toBe(0)
    const launch = cli(f, ["ui-review", "pi", "--model", "provider/vendor/model"], path.join(f.root, "work"))
    expect(launch.code, launch.err).toBe(0)
    const child = JSON.parse(launch.out)
    expect(child.cwd).toBe(path.join(f.root, "work"))
    expect(child.argv.slice(-2)).toEqual(["--model", "provider/vendor/model"])
    expect(JSON.parse(fs.readFileSync(f.file, "utf8")).profiles.dev.settings).toBeUndefined()
  })
})
