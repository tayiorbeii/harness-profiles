// T3 no-turn host (acceptance A06-A09, A13-A14 at implementation level): `hprof t3-pi PROFILE pi --
// <inventory|capability argv>` resolves the CURRENT registered profile, composes the guarded session
// host and runs stock Pi `runRpcMode` on the REAL installed Pi 1.4.0 in the caller's cwd. Synthetic
// registration, manifest, base auth/models/settings, HOME, provider module and transcripts only;
// no provider request, model turn, network, T3 settings or real config. Skipped when Pi 1.4.0 or
// Node 24 is absent.
import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { main } from "./launch/helpers.ts"
import { available, CANARY, environment, hostFixture, type HostFixture } from "./t3/host-fixture.ts"

const scratch: Array<string> = []
afterEach(() => { for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

const INVENTORY = ["--mode", "rpc", "--no-session", "--offline"]
const CAPABILITY = ["--mode", "rpc", "--no-session", "--offline", "--no-extensions", "--no-tools"]

/** A minimal JSONL RPC client: one command at a time, correlated by id. */
const rpc = (f: HostFixture, command: ReadonlyArray<string>) => {
  const child = Bun.spawn(command as Array<string>, { cwd: f.caller, env: environment(f), stdin: "pipe", stdout: "pipe", stderr: "pipe" })
  const lines: Array<string> = []
  const events: Array<any> = []
  const waiting = new Map<string, (message: any) => void>()
  let pending = ""
  const stdout = (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of child.stdout) {
      pending += decoder.decode(chunk, { stream: true })
      let index
      while ((index = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, index)
        pending = pending.slice(index + 1)
        lines.push(line)
        const message = JSON.parse(line)
        if (message.type === "response" && waiting.has(message.id)) {
          waiting.get(message.id)!(message)
          waiting.delete(message.id)
        } else events.push(message)
      }
    }
  })()
  const stderr = new Response(child.stderr).text()
  let serial = 0
  const send = (body: Record<string, unknown>) => new Promise<any>((resolve, reject) => {
    const id = `t3-${++serial}`
    const timer = setTimeout(() => reject(new Error(`no response to ${String(body.type)}`)), 20_000)
    waiting.set(id, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ id, ...body })}\n`)
    child.stdin.flush()
  })
  const close = async () => {
    child.stdin.end()
    const code = await child.exited
    await stdout
    return { code, lines, events, stderr: await stderr }
  }
  return { send, close, sent: () => serial }
}
const t3pi = (f: HostFixture, variant: string, argv: ReadonlyArray<string>) => rpc(f, [process.execPath, main, "t3-pi", "ui-expert", variant, "--", ...argv])
const once = (f: HostFixture, argv: ReadonlyArray<string>, variant = "pi") => {
  const r = Bun.spawnSync([process.execPath, main, "t3-pi", "ui-expert", variant, "--", ...argv], { cwd: f.caller, env: environment(f), stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }
}
const records = (f: HostFixture) =>
  fs.existsSync(path.join(f.markers, "module-start")) ? fs.readFileSync(path.join(f.markers, "module-start"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []
const skillCommands = (response: any) => response.data.commands.filter((c: any) => c.source === "skill").map((c: any) => `${c.name}: ${c.description}`)
const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

describe.skipIf(!available)("hprof t3-pi no-turn host on installed Pi 1.4.0", () => {
  test("A06/A07/A09 inventory: correlated stock JSONL, current selection and selected module, caller cwd, guards over stock RPC", async () => {
    const f = hostFixture()
    const foreignBytes = fs.readFileSync(f.foreign, "utf8")
    const client = t3pi(f, "pi", INVENTORY)
    const state = await client.send({ type: "get_state" })
    const models = await client.send({ type: "get_available_models" })
    const commands = await client.send({ type: "get_commands" })
    // Stock extension command errors arrive as extension_error events; prompt success means handled.
    const deny = await client.send({ type: "prompt", message: "/fixture-deny" })
    await settle()
    const safe = await client.send({ type: "prompt", message: "/fixture-safe" })
    const named = await client.send({ type: "get_state" })
    const extSwitch = await client.send({ type: "prompt", message: "/fixture-switch" })
    const reload = await client.send({ type: "prompt", message: "/fixture-reload" })
    const denyAgain = await client.send({ type: "prompt", message: "/fixture-deny" })
    await settle()
    const rpcSwitch = await client.send({ type: "switch_session", sessionPath: f.foreign })
    const fresh = await client.send({ type: "new_session" })
    const after = await client.send({ type: "get_commands" })
    const result = await client.close()

    expect(result.code, result.stderr).toBe(0)
    // Every stdout record is JSON; each response correlates to exactly one request.
    const parsed = result.lines.map((line) => JSON.parse(line))
    const responses = parsed.filter((m) => m.type === "response")
    expect(responses.map((m) => m.id).sort()).toEqual(Array.from({ length: client.sent() }, (_, i) => `t3-${i + 1}`).sort())
    expect(new Set(responses.map((m) => m.id)).size).toBe(responses.length)
    expect([state, models, commands, deny, safe, named, extSwitch, reload, denyAgain, rpcSwitch, fresh, after].every((r) => r.success === true)).toBe(true)
    expect(state.command).toBe("get_state")
    expect(result.stderr).not.toContain(CANARY)

    expect(`${state.data.model.provider}/${state.data.model.id}`).toBe("fakeprov/fake-model")
    expect(state.data.sessionFile).toBeUndefined()
    expect(models.data.models.map((m: any) => m.id).sort()).toEqual(["fake-model", "fake-other"])
    // Current curated skills (base alpha+beta, add gamma, exclude beta) and the selected module's commands only.
    expect(skillCommands(commands).map((c: string) => c.split(":").slice(0, 2).join(":"))).toEqual(["skill:alpha", "skill:gamma"])
    expect(commands.data.commands.filter((c: any) => c.source === "extension").map((c: any) => c.name).sort()).toEqual(["fixture-deny", "fixture-reload", "fixture-safe", "fixture-switch"])

    const errors = result.events.filter((m) => m.type === "extension_error").map((m) => String(m.error))
    expect(errors.filter((e) => e.includes("HPROF_SESSION_REFUSED")).length).toBe(2)
    expect(errors.some((e) => e.includes("FOREIGN_SWITCH_ACCEPTED"))).toBe(false)
    expect(named.data.sessionName).toBe("owned setup")
    expect(rpcSwitch.data).toEqual({ cancelled: true })
    expect(after.data.commands.filter((c: any) => c.source === "extension").length).toBe(4)

    // The selected module ran in the CALLER cwd, with no tools, no stale T3 value, in the private invocation agent dir.
    const starts = records(f)
    expect(starts.length).toBeGreaterThan(0)
    for (const start of starts) {
      expect(start.cwd).toBe(fs.realpathSync(f.caller))
      expect(start.tools).toEqual([])
      expect(start.canary).toBeNull()
      expect(start.agentDir.startsWith(f.invocations + path.sep)).toBe(true)
    }
    // No Bridge or ambient extension loaded; foreign transcript untouched; disposable invocation root removed.
    expect(fs.readdirSync(f.markers)).toEqual(["module-start"])
    expect(fs.readFileSync(f.foreign, "utf8")).toBe(foreignBytes)
    expect(fs.readdirSync(f.invocations)).toEqual([])
    expect(fs.existsSync(path.join(f.root, "state", "profiles"))).toBe(false)
  }, 120_000)

  test("A08 capability: every extension and tool disabled, selected skills retained, no module execution", async () => {
    const f = hostFixture()
    const client = t3pi(f, "pi", CAPABILITY)
    const state = await client.send({ type: "get_state" })
    const commands = await client.send({ type: "get_commands" })
    const result = await client.close()
    expect(result.code, result.stderr).toBe(0)
    expect(result.lines.every((line) => JSON.parse(line).type !== undefined)).toBe(true)
    expect(state.data.model.id).toBe("fake-model")
    expect(commands.data.commands.map((c: any) => `${c.source}:${c.name}`)).toEqual(["skill:skill:alpha", "skill:skill:gamma"])
    expect(fs.readdirSync(f.markers)).toEqual([])
    expect(fs.readdirSync(f.invocations)).toEqual([])
  }, 60_000)

  test("model flags select within the catalog; an unknown model is refused on stderr with clean stdout", async () => {
    const f = hostFixture()
    const client = t3pi(f, "pi", [...INVENTORY, "--model", "fake-other", "--provider", "fakeprov"])
    const state = await client.send({ type: "get_state" })
    expect((await client.close()).code).toBe(0)
    expect(state.data.model.id).toBe("fake-other")
    const unknown = once(f, [...CAPABILITY, "--model", "no-such-model"])
    expect(unknown.code).toBe(1)
    expect(unknown.out).toBe("")
    expect(unknown.err).toContain("T3_HOST_EXIT")
  }, 60_000)

  test("A13/A14: membership and SKILL.md changes apply at the next launch; resolver refusals survive", async () => {
    const f = hostFixture()
    const first = t3pi(f, "pi", CAPABILITY)
    const before = skillCommands(await first.send({ type: "get_commands" }))
    await first.close()
    // Change membership (drop alpha, add beta back) and gamma's SKILL.md; no facade or argument changes.
    f.data.profiles["ui-expert"].exclude = ["alpha"]
    f.save()
    fs.writeFileSync(path.join(f.root, "managed", "gamma", "SKILL.md"), "---\nname: gamma\ndescription: Edited between launches.\n---\n# Gamma\n")
    const second = t3pi(f, "pi", CAPABILITY)
    const after = skillCommands(await second.send({ type: "get_commands" }))
    await second.close()
    expect(before).toEqual(["skill:alpha: Fixture skill for public tests.", "skill:gamma: Fixture skill for public tests."])
    expect(after).toEqual(["skill:beta: Fixture skill for public tests.", "skill:gamma: Edited between launches."])
    // An unknown selected skill is still a resolver refusal; nothing starts and no invocation state remains.
    f.data.profiles["ui-expert"].add = ["no-such-skill"]
    f.save()
    const refused = once(f, CAPABILITY)
    expect(refused.code).toBe(1)
    expect(refused.out).toBe("")
    expect(refused.err).toMatch(/error\[[A-Z_]+\]/)
    expect(fs.existsSync(f.invocations) ? fs.readdirSync(f.invocations) : []).toEqual([])
  }, 60_000)

  test("through an applied facade: the facade bytes never change while the live selection does", async () => {
    const f = hostFixture()
    const cli = (args: ReadonlyArray<string>) => Bun.spawnSync([process.execPath, main, ...args], { cwd: f.root, env: environment(f), stdout: "pipe", stderr: "pipe" })
    const preview = JSON.parse(cli(["t3-pi-prepare", "--variant", "pi", "--profile", "ui-expert", "--json"]).stdout.toString())
    expect(cli(["t3-pi-prepare", "--variant", "pi", "--profile", "ui-expert", "--apply", "--expect", preview.previewId, "--json"]).exitCode).toBe(0)
    const facade = path.join(f.root, "state", "integrations", "t3", "bin", "ui-expert--pi")
    const bytes = fs.readFileSync(facade, "utf8")
    const launch = async () => {
      const client = rpc(f, [facade, ...CAPABILITY])
      const commands = skillCommands(await client.send({ type: "get_commands" }))
      expect((await client.close()).code).toBe(0)
      return commands.map((c: string) => c.split(":").slice(0, 2).join(":"))
    }
    expect(await launch()).toEqual(["skill:alpha", "skill:gamma"])
    f.data.profiles["ui-expert"].add = []
    f.save()
    expect(await launch()).toEqual(["skill:alpha"])
    expect(fs.readFileSync(facade, "utf8")).toBe(bytes)
  }, 90_000)

  test("Bridge stays unavailable before any state; real sessions without T3's supervision inputs start nothing; a foreign fork source is refused before activation; inventories coexist", async () => {
    const f = hostFixture()
    const bridge = once(f, INVENTORY, "claude-bridge")
    expect(bridge.code).toBe(1)
    expect(bridge.err).toContain("T3_BRIDGE_UNQUALIFIED")
    expect(fs.existsSync(path.join(f.root, "state"))).toBe(false)
    const hook = path.join(f.root, "t3-hook.ts")
    for (const argv of [["--mode", "rpc", "--extension", hook], ["--mode", "rpc", "--session", f.foreign, "--extension", hook]]) {
      const r = once(f, argv)
      expect(r.code).toBe(1)
      expect(r.out).toBe("")
      expect(r.err).toContain("T3_SUPERVISION_MODE_MISSING")
      expect(fs.readdirSync(f.invocations)).toEqual([])
    }
    const sessions = path.join(f.variantRoot, "sessions")
    expect(fs.existsSync(sessions) ? fs.readdirSync(sessions) : []).toEqual([])
    // The CLI fork is admitted (owned, offline, no extensions/tools), but an unowned source never reaches Pi.
    const foreignBytes = fs.readFileSync(f.foreign, "utf8")
    const fork = once(f, ["--mode", "rpc", "--offline", "--no-extensions", "--no-tools", "--fork", f.foreign])
    expect(fork.code).toBe(1)
    expect(fork.out).toBe("")
    expect(fork.err).toContain("HPROF_SESSION_REFUSED")
    expect(fs.readdirSync(path.join(f.variantRoot, "sessions"))).toEqual([])
    expect(fs.readdirSync(path.join(f.variantRoot, "session-owners"))).toEqual([])
    expect(fs.readFileSync(f.foreign, "utf8")).toBe(foreignBytes)
    expect(fs.readdirSync(f.invocations)).toEqual([])

    const [a, b] = [t3pi(f, "pi", CAPABILITY), t3pi(f, "pi", INVENTORY)]
    await Promise.all([a.send({ type: "get_state" }), b.send({ type: "get_state" })])
    expect(fs.readdirSync(f.invocations).length).toBe(2)
    for (const dir of fs.readdirSync(f.invocations)) {
      expect((fs.statSync(path.join(f.invocations, dir)).mode & 0o777).toString(8)).toBe("700")
      const owner = JSON.parse(fs.readFileSync(path.join(f.invocations, dir, "owner.json"), "utf8"))
      expect(owner).toMatchObject({ version: 1, kind: "hprof-t3-invocation", namespace: "t3/ui-expert/pi" })
      expect(JSON.stringify(owner)).not.toContain(CANARY)
    }
    expect([(await a.close()).code, (await b.close()).code]).toEqual([0, 0])
    expect(fs.readdirSync(f.invocations)).toEqual([])
  }, 90_000)

  test("a linked invocation parent is refused before any host file is written", () => {
    const f = hostFixture()
    const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-t3-elsewhere-")))
    scratch.push(elsewhere)
    fs.mkdirSync(path.join(f.root, "state", "integrations", "t3"), { recursive: true })
    fs.symlinkSync(elsewhere, path.join(f.root, "state", "integrations", "t3", "profiles"))
    const r = once(f, CAPABILITY)
    expect(r.code).toBe(1)
    expect(r.out).toBe("")
    expect(r.err).toContain("T3_UNSAFE_PATH")
    expect(fs.readdirSync(elsewhere)).toEqual([])
  }, 30_000)
})
