// Port of the trial tests in test/adoption.test.js plus refusal, interruption
// and a manifest v2 trial on real Pi 1.4.0 (shared identity via SDK host).
import { BunServices } from "@effect/platform-bun"
import { describe, expect, test } from "bun:test"
import { Effect, Exit, Fiber, Layer } from "effect"
import { spawn } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { trialProfile } from "../../../src/adoption/trial.ts"
import { loadManifest } from "../../../src/domain/manifest.ts"
import { FIXTURE_SERVER, NODE, PI_RELEASE, piUnavailableReason, readMarkers } from "../../fixtures/mcp/pi-rpc.ts"
import { fixture } from "../domain/fixture.ts"
import { layer, realFs } from "../views/helpers.ts"
import { cliEnvironment, main, native, runSync } from "./helpers.ts"

const NAMES = "import fs from 'node:fs';import path from 'node:path';const args=process.argv.slice(2);console.log(JSON.stringify({names:args.flatMap((a,i)=>a==='--skill'?[fs.readFileSync(path.join(args[i+1],'SKILL.md'),'utf8').match(/name: (.+)/)[1]]:[]),ephemeral:args.includes('--no-session'),args}));"

describe("trial", () => {
  test("one-session draft trial loads the explicit draft reference and cleans without promotion", () => {
    const f = fixture(); native(f, NAMES); const original = fs.readFileSync(f.file)
    const r = runSync(["trial", f.file, "dev", "authored", "draft", "--", "--print", "hi"])
    expect(r.stderr).toBe(""); expect(r.status).toBe(0)
    const observed = JSON.parse(r.stdout)
    expect(observed.names.sort()).toEqual(["alpha", "draft", "gamma"]); expect(observed.ephemeral).toBe(true)
    expect(observed.args.slice(-2)).toEqual(["--print", "hi"])
    expect(fs.readFileSync(f.file)).toEqual(original)
    expect(fs.readdirSync(path.join(f.data.stateRoot, "trials"))).toEqual([])
    expect(fs.existsSync(path.join(f.root, "drafts/draft/SKILL.md"))).toBe(true)
    expect(fs.existsSync(path.join(f.data.stateRoot, "profiles"))).toBe(false) // no grant/view for the real profile
  })

  test("trial preserves unexpected native state rather than recursive deletion", () => {
    const f = fixture()
    native(f, "import fs from 'node:fs';import path from 'node:path';fs.writeFileSync(path.join(process.env.PI_CODING_AGENT_DIR,'auth.json'),'fixture-only');")
    const r = runSync(["trial", f.file, "dev", "authored", "draft", "--"])
    expect(r.status).toBe(0); expect(r.stderr).toMatch(/^hprof: native\/unowned state preserved at .*trials[\\/]trial-/)
    const trials = path.join(f.data.stateRoot, "trials"); const trialRoot = path.join(trials, fs.readdirSync(trials)[0]!)
    expect(fs.readFileSync(path.join(trialRoot, "state/profiles/dev/pi/native/auth.json"), "utf8")).toBe("fixture-only")
    expect(fs.existsSync(path.join(trialRoot, "manifest.json"))).toBe(false)
    expect(fs.existsSync(path.join(trialRoot, "state/profiles/dev/pi/generations"))).toBe(false)
  })

  test("unsafe drafts, undeclared draft roots, collisions and refused flags fail before any write", () => {
    const f = fixture(); native(f, NAMES)
    f.skill("drafts/alpha-copy", "alpha")
    const cases: Array<[Array<string>, RegExp]> = [
      [["authored", "../authored/alpha", "--"], /RESOURCE_UNSAFE/],
      [["manual", "draft", "--"], /TRIAL_NO_DRAFT_ROOT/],
      [["authored", "alpha-copy", "--"], /TRIAL_NAME_COLLISION/],
      [["authored", "draft", "--", "--session-dir", "x"], /LAUNCH_FLAG_REFUSED/],
      [["authored", "draft", "extra", "--"], /error\[USAGE\]/]
    ]
    for (const [args, expected] of cases) {
      const r = runSync(["trial", f.file, "dev", ...args])
      expect(r.status).not.toBe(0); expect(r.stdout).toBe(""); expect(r.stderr).toMatch(expected)
      expect(fs.existsSync(f.data.stateRoot)).toBe(false)
    }
  }, 20_000)

  test.skipIf(process.platform === "win32")("interruption ends the session and still cleans owned resources", async () => {
    const f = fixture(); const pidFile = path.join(f.root, "child.pid")
    native(f, `(await import('node:fs')).writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));setInterval(()=>{},1000);`)
    const services = Layer.merge(BunServices.layer, layer())
    const exit = await Effect.runPromise(Effect.gen(function*() {
      const manifest = yield* loadManifest(f.file)
      const fiber = yield* Effect.forkChild(trialProfile(manifest, "dev", "authored", "draft", []))
      while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, "utf8") === "") yield* Effect.sleep("20 millis")
      return yield* Effect.andThen(Fiber.interrupt(fiber), Fiber.await(fiber))
    }).pipe(Effect.provide(services)))
    expect(Exit.hasInterrupts(exit)).toBe(true)
    expect(() => process.kill(Number(fs.readFileSync(pidFile, "utf8")), 0)).toThrow()
    expect(fs.readdirSync(path.join(f.data.stateRoot, "trials"))).toEqual([])
  })
})

const unavailable = piUnavailableReason()
describe.skipIf(unavailable !== undefined)("v2 trial on real Pi 1.4.0 (shared identity via SDK host)", () => {
  test("draft + profile skills only, profile MCP selection only, shared model cache only, trial cleaned", async () => {
    const f = fixture()
    const base = path.join(f.root, "base"); const markers = path.join(f.root, "markers.jsonl")
    const write = (file: string, body: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body) }
    write(path.join(base, "auth.json"), JSON.stringify({ fakeprov: { type: "api_key", key: "fake-key-not-real" } }))
    write(path.join(base, "models.json"), JSON.stringify({ providers: { fakeprov: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "fake-key-not-real", models: [{ id: "fake-model" }] } } }))
    write(path.join(base, "settings.json"), JSON.stringify({ defaultProvider: "fakeprov", defaultModel: "fake-model" }))
    write(path.join(base, "skills", "base-skill", "SKILL.md"), "---\nname: base-skill\ndescription: base\n---\n")
    const listing = () => (fs.readdirSync(base, { recursive: true }) as Array<string>).sort().map((e) => [e, fs.lstatSync(path.join(base, e)).isFile() ? fs.readFileSync(path.join(base, e), "utf8") : "<dir>"])
    const before = listing()
    Object.assign(f.data, {
      version: 2,
      targets: { pi: { executable: "pi", env: [] } },
      native: { pi: { baseAgentDir: base, package: { root: PI_RELEASE, node: NODE } } },
      mcp: { servers: { docs: { command: NODE, args: [FIXTURE_SERVER, "stdio", markers, "docs", "lookup"], exposure: "direct" }, unused: { command: NODE, args: [FIXTURE_SERVER, "stdio", markers, "unused"] } }, base: ["docs"] }
    })
    f.save()
    const child = spawn(process.execPath, [main, "trial", f.file, "dev", "authored", "draft", "--", "--mode", "rpc"], {
      cwd: os.tmpdir(), env: { PATH: process.env.PATH!, HOME: path.join(f.root, "work"), TMPDIR: os.tmpdir() }, stdio: ["pipe", "pipe", "pipe"]
    })
    const events: Array<any> = []; let buffer = ""; let stderr = ""; let exited = false
    child.once("exit", () => { exited = true })
    child.stderr.on("data", (c) => (stderr += c))
    child.stdout.on("data", (c) => {
      buffer += c
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1)
        if (line) events.push(JSON.parse(line))
      }
    })
    child.stdin.write(`${JSON.stringify({ id: "cmds", type: "get_commands" })}\n`)
    let commands: any
    for (const end = Date.now() + 30_000; !commands && !exited && Date.now() < end; await Bun.sleep(50)) commands = events.find((e) => e.id === "cmds")
    await Bun.sleep(1500) // MCP background connection
    child.kill("SIGTERM")
    for (const end = Date.now() + 15_000; !exited && Date.now() < end;) await Bun.sleep(50)
    expect(stderr).not.toContain("fake-key-not-real")
    const names = commands.data.commands.map((c: any) => c.name)
    expect(names).toContain("skill:alpha"); expect(names).toContain("skill:gamma"); expect(names).toContain("skill:draft")
    expect(names).not.toContain("skill:beta"); expect(names).not.toContain("skill:base-skill")
    const spawned = readMarkers(markers).filter((m) => m.event === "spawned").map((m) => m.label)
    expect(spawned).toContain("docs"); expect(spawned).not.toContain("unused")
    const after = listing()
    expect(after.filter(([name]) => name !== "models-store.json")).toEqual(before)
    expect(after.find(([name]) => name === "models-store.json")).toEqual(["models-store.json", "{}"])
    // Pi shares the base catalog cache; its mutable runtime settings stay private:
    // preserved and reported; every hprof-owned file (manifest, view, generation) is gone.
    const trials = path.join(f.data.stateRoot, "trials")
    const [token] = fs.readdirSync(trials)
    expect(stderr).toContain(`hprof: native/unowned state preserved at ${path.join(fs.realpathSync(trials), token!)}`)
    const left = (fs.readdirSync(path.join(trials, token!), { recursive: true }) as Array<string>).filter((e) => fs.lstatSync(path.join(trials, token!, e)).isFile())
    expect(left.sort()).toEqual(["state/profiles/dev/pi/native/pi-runtime/settings.json"])
  }, 90_000)
})
if (unavailable !== undefined) test.skip(`real Pi trial skipped: ${unavailable}`, () => {})

// Review follow-up: trial cleanup may delete only what this trial created.
describe("trial cleanup containment", () => {
  test("a session that rewrites the trial manifest cannot retarget cleanup outside the trial", () => {
    const f = fixture()
    const victim = path.join(f.root, "victim")
    fs.mkdirSync(path.join(victim, "profiles", "dev"), { recursive: true })
    native(f, `import fs from "node:fs";import path from "node:path";const t=${JSON.stringify(path.join(f.data.stateRoot, "trials"))};for (const d of fs.readdirSync(t)) { const m=path.join(t,d,"manifest.json"); const j=JSON.parse(fs.readFileSync(m,"utf8")); j.stateRoot=${JSON.stringify(victim)}; fs.writeFileSync(m, JSON.stringify(j)) }`)
    const r = runSync(["trial", f.file, "dev", "authored", "draft", "--"])
    expect(fs.existsSync(path.join(victim, "profiles", "dev"))).toBe(true)
    expect(r.status).toBe(1)
    expect(r.stderr).toBe("hprof: error[TRIAL_MANIFEST_DRIFT]: trial manifest drift; preserved for inspection\n")
    const trials = path.join(f.data.stateRoot, "trials"); const [token] = fs.readdirSync(trials)
    // The trial's own view was still cleaned from the manifest hprof wrote; only the drifted manifest stays.
    expect(fs.readdirSync(path.join(trials, token!))).toEqual(["manifest.json"])
  })

  test("trial works with local bindings (the resolved trial manifest is never re-bound)", () => {
    const f = fixture(); native(f, NAMES)
    const portable = structuredClone(f.data)
    const bindings = { version: 1, host: "trial-host", stateRoot: portable.stateRoot, sources: {} as Record<string, unknown>, profiles: { dev: { cwd: portable.profiles.dev.cwd } }, targets: { pi: { executable: portable.targets.pi.executable, prefixArgs: portable.targets.pi.prefixArgs } } }
    delete portable.stateRoot; delete portable.profiles.dev.cwd; delete portable.targets.pi
    for (const [id, source] of Object.entries(portable.sources) as Array<[string, any]>) {
      bindings.sources[id] = { root: source.root, ...(source.draftRoot ? { draftRoot: source.draftRoot } : {}) }
      delete source.root; delete source.draftRoot
    }
    portable.targets.pi = { env: [] }
    const portableFile = path.join(f.root, "portable.json"); fs.writeFileSync(portableFile, JSON.stringify(portable))
    const bindingsFile = path.join(f.root, "bindings.json"); fs.writeFileSync(bindingsFile, JSON.stringify(bindings))
    const r = Bun.spawnSync([process.execPath, main, "--bindings", bindingsFile, "trial", portableFile, "dev", "authored", "draft", "--"], { env: cliEnvironment({ HPROF_HOST: "trial-host" }), stdout: "pipe", stderr: "pipe" })
    expect(r.stderr.toString()).toBe(""); expect(r.exitCode).toBe(0)
    expect(JSON.parse(r.stdout.toString()).names.sort()).toEqual(["alpha", "draft", "gamma"])
    expect(fs.readdirSync(path.join(f.data.stateRoot, "trials"))).toEqual([])
  })

  test.skipIf(process.platform === "win32")("a view swapped for a link after removeView: cleanup deletes nothing through it", async () => {
    const f = fixture(); native(f, "process.exit(0)")
    const user = path.join(f.root, "user-dir")
    fs.mkdirSync(path.join(user, "native"), { recursive: true }) // an empty user dir the rmdir chain could hit
    fs.writeFileSync(path.join(user, "receipt.json"), "USER RECEIPT\n"); fs.writeFileSync(path.join(user, "owner.json"), "USER OWNER\n")
    let armed = false; let swapped = false
    const services = Layer.merge(BunServices.layer, layer({ fs: {
      writeFile: (file: string, data: Uint8Array, options?: any) => {
        if (file.endsWith("journal.json") && new TextDecoder().decode(data).includes('"kind": "remove"')) armed = true
        return realFs.writeFile(file, data, options)
      },
      remove: (file: string, options?: any) =>
        Effect.tap(realFs.remove(file, options), () => {
          if (!armed || swapped || !file.endsWith(path.join("dev", "pi", ".lock"))) return Effect.void
          return Effect.sync(() => { // removeView released its lock: another process swaps the view for a link
            swapped = true
            const view = path.dirname(file)
            fs.renameSync(view, `${view}.moved`); fs.symlinkSync(user, view)
          })
        })
    } }))
    const exit = await Effect.runPromiseExit(Effect.flatMap(loadManifest(f.file), (m) => trialProfile(m, "dev", "authored", "draft", [])).pipe(Effect.provide(services)))
    expect(swapped).toBe(true)
    expect(fs.readFileSync(path.join(user, "receipt.json"), "utf8")).toBe("USER RECEIPT\n")
    expect(fs.readFileSync(path.join(user, "owner.json"), "utf8")).toBe("USER OWNER\n")
    expect(fs.existsSync(path.join(user, "native"))).toBe(true)
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("VIEW_UNSAFE_PATH")
  })

  test.skipIf(process.platform === "win32")("a session that swaps the trial state dir for a link: cleanup claims, writes and removes nothing through it", () => {
    const f = fixture()
    const victim = path.join(f.root, "victim")
    fs.mkdirSync(path.join(victim, "profiles", "dev", "pi"), { recursive: true }) // empty user dirs the rmdir chain could hit
    fs.writeFileSync(path.join(victim, "keep.txt"), "user\n")
    // <private root> = <trial>/state/profiles/dev/pi/native: replace <trial>/state with a link to the victim.
    native(f, `import fs from "node:fs";import path from "node:path";const s=path.resolve(process.env.PI_CODING_AGENT_DIR,"../../../..");fs.renameSync(s,s+".moved");fs.symlinkSync(${JSON.stringify(victim)},s)`)
    const r = runSync(["trial", f.file, "dev", "authored", "draft", "--"])
    const listing = (dir: string): Array<string> => fs.readdirSync(dir, { recursive: true }).map(String).sort()
    expect(listing(victim)).toEqual(["keep.txt", "profiles", path.join("profiles", "dev"), path.join("profiles", "dev", "pi")])
    expect(r.status).toBe(0)
    expect(r.stderr).toMatch(/^hprof: native\/unowned state preserved at .*trials\/trial-/)
    const trials = path.join(f.data.stateRoot, "trials"); const [token] = fs.readdirSync(trials)
    // The real trial state (moved by the session) and the manifest are preserved for inspection.
    expect(fs.readdirSync(path.join(trials, token!)).sort()).toEqual(["manifest.json", "state", "state.moved"])
  })
})
