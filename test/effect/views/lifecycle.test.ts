// Scoped lock lifetime, step-group interruption policy, extensible generated
// files, and the Pi-preference view cases ported from test/preferences.test.js.
import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { systemError } from "effect/PlatformError"
import * as fs from "node:fs"
import * as path from "node:path"
import { withLock } from "../../../src/views/lock.ts"
import { applyView, recoverView, removeView, viewLocation } from "../../../src/views/transactions.ts"
import { fixture } from "../domain/fixture.ts"
import { current, failure, hprof, layer, linkType, realFs, replan, run } from "./helpers.ts"

describe("scoped writer lock", () => {
  test("released exactly once on success and failure; never a lock that is no longer ours", async () => {
    const f = fixture(); const p = await current(f); const root = viewLocation(p); const lock = path.join(root, ".lock")
    let removals = 0
    const fsHooks = { remove: (file: string, options?: any) => { if (file === lock) removals++; return realFs.remove(file, options) } }
    expect(await run(withLock(root, Effect.sync(() => fs.existsSync(lock))), { fs: fsHooks })).toBe(true)
    expect(fs.existsSync(lock)).toBe(false); expect(removals).toBe(1)
    await run(Effect.exit(withLock(root, Effect.fail("boom"))), { fs: fsHooks })
    expect(fs.existsSync(lock)).toBe(false); expect(removals).toBe(2)
    const foreign = JSON.stringify({ pid: 1, host: "x", token: "someone-else" })
    await run(withLock(root, Effect.sync(() => { fs.unlinkSync(lock); fs.writeFileSync(lock, foreign) })), { fs: fsHooks })
    expect(fs.readFileSync(lock, "utf8")).toBe(foreign); expect(removals).toBe(2)
  })

  test("an interrupt during a journaled step group takes effect only after the group commits", async () => {
    const f = fixture(); const p = await current(f); const root = viewLocation(p)
    const exit = await Effect.runPromise(Effect.gen(function*() {
      const entered = yield* Deferred.make<void>()
      const makeDirectory = (dir: string, options?: any) =>
        Effect.andThen(realFs.makeDirectory(dir, options), dir.endsWith("skills")
          ? Effect.andThen(Deferred.succeed(entered, undefined), Effect.sleep("50 millis"))
          : Effect.void)
      const fiber = yield* Effect.forkChild(applyView(p, replan(f)).pipe(Effect.provide(layer({ fs: { makeDirectory } }))))
      yield* Deferred.await(entered)
      return yield* Fiber.interrupt(fiber).pipe(Effect.andThen(Fiber.await(fiber)))
    }))
    expect(Exit.isFailure(exit) && Exit.hasInterrupts(exit)).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(root, "receipt.json"), "utf8")).current).toBe(p.id)
    for (const leftover of ["journal.json", "receipt.json.next", ".lock"]) expect(fs.existsSync(path.join(root, leftover))).toBe(false)
  })
})

describe("generated files declared by the plan", () => {
  const module = { relative: "hprof-mcp.mjs", content: "export default {}\n" }

  test("are written 0600, owned by hash, drift-checked and removed", async () => {
    const f = fixture(); const p = { ...(await current(f)), generated: [module] }
    const result = await run(applyView(p, replan(f)))
    const file = path.join(result.generation, module.relative)
    expect(fs.readFileSync(file, "utf8")).toBe(module.content)
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    const receipt = JSON.parse(fs.readFileSync(path.join(viewLocation(p), "receipt.json"), "utf8"))
    expect(Object.keys(receipt.generations[0].entries)).toEqual(["settings.json", "hprof-mcp.mjs", "skills/alpha", "skills/gamma"])
    fs.writeFileSync(file, "tampered")
    expect(await failure(removeView(p))).toBe("VIEW_DRIFT: owned entry drift: hprof-mcp.mjs")
    fs.writeFileSync(file, module.content)
    await run(removeView(p))
    expect(fs.existsSync(result.generation)).toBe(false)
  })

  test("unsafe or shadowing names are refused before any write", async () => {
    const f = fixture(); const base = await current(f)
    for (const generated of [[{ relative: "../escape.mjs", content: "" }], [{ relative: ".hidden", content: "" }], [{ relative: "settings.json", content: "" }], [{ relative: "skills", content: "" }], [{ relative: "a/b.mjs", content: "" }], [module, module]]) {
      expect(await failure(applyView({ ...base, generated }, replan(f)))).toBe("VIEW_UNSAFE_PATH: unsafe generated file name")
    }
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("an interrupted apply's generated file is removed by recover", async () => {
    const f = fixture(); const p = { ...(await current(f)), generated: [module] }
    const denied = { host: { linkDirectory: () => Effect.fail(systemError({ _tag: "PermissionDenied", module: "test", method: "linkDirectory" })) } }
    expect(await failure(applyView(p, replan(f)), denied)).toMatch(/^VIEW_LINK_UNSUPPORTED/)
    const dir = path.join(viewLocation(p), "generations", p.id)
    expect(fs.existsSync(path.join(dir, module.relative))).toBe(true)
    expect(await run(recoverView(p))).toEqual({ recovered: true, committed: false })
    expect(fs.existsSync(dir)).toBe(false)
  })
})

describe("Pi preferences in owned views (port of test/preferences.test.js; native run is Phase 3)", () => {
  test("two profiles apply distinct declared preferences without changing curation or ordinary settings", async () => {
    const f = fixture()
    f.data.profiles.dev.settings = { pi: { defaultProvider: "anthropic", defaultModel: "fixture-model-a", defaultThinkingLevel: "low", quietStartup: false } }
    f.data.profiles.other = structuredClone(f.data.profiles.dev)
    f.data.profiles.other.settings.pi = { defaultProvider: "openai", defaultModel: "fixture-model-b", defaultThinkingLevel: "high", quietStartup: "header" }
    f.save()
    const ordinary = path.join(f.root, "work/.pi/settings.json"); fs.mkdirSync(path.dirname(ordinary), { recursive: true })
    fs.writeFileSync(ordinary, '{"quietStartup":true}'); const original = fs.readFileSync(ordinary)
    const plans = ["dev", "other"].map((id) => { const r = hprof("plan", f.file, id, "--json"); expect(r.status).toBe(0); return JSON.parse(r.stdout) })
    expect(fs.existsSync(f.data.stateRoot)).toBe(false); expect(plans[0].privateRoot).not.toBe(plans[1].privateRoot)
    for (const [i, id] of ["dev", "other"].entries()) {
      expect(hprof("apply", f.file, id).status).toBe(0)
      const settings = JSON.parse(fs.readFileSync(path.join(plans[i].privateRoot, "settings.json"), "utf8"))
      for (const [key, value] of Object.entries(f.data.profiles[id].settings.pi)) expect(settings[key]).toEqual(value)
      expect(settings.skills).toEqual([]); expect(settings.packages).toEqual([]); expect(settings.defaultProjectTrust).toBe("never")
    }
    expect(fs.readFileSync(ordinary)).toEqual(original)
  })

  test("preference fields/types are explicit; discovery/root/env/auth and other-agent preferences fail before writes", () => {
    const f = fixture()
    const attempts = [{ pi: { skills: [] } }, { pi: { packages: [] } }, { pi: { extensions: [] } }, { pi: { prompts: [] } }, { pi: { themes: [] } }, { pi: { defaultProjectTrust: "always" } }, { pi: { sessionDir: "/outside" } }, { pi: { env: { API_KEY: "not-allowed" } } }, { pi: { auth: {} } }, { pi: { defaultProvider: 1 } }, { pi: { defaultModel: "" } }, { pi: { defaultModel: "bad\nvalue" } }, { pi: { defaultThinkingLevel: "superhigh" } }, { pi: { quietStartup: "yes" } }, { claude: { quietStartup: true } }]
    for (const settings of attempts) {
      f.data.profiles.dev.settings = settings; f.save()
      for (const command of ["plan", "apply"]) {
        const r = hprof(command, f.file, "dev")
        expect(r.status).toBe(1); expect(r.stderr).toMatch(/^hprof: error\[MANIFEST_INVALID\]/); expect(r.stderr).not.toContain("not-allowed")
      }
      expect(fs.existsSync(f.data.stateRoot)).toBe(false)
    }
  }, 60_000)

  test("changing preferences needs explicit remove/reapply and preserves native/unowned state", () => {
    const f = fixture(); f.data.profiles.dev.settings = { pi: { defaultModel: "fixture-model-a", quietStartup: true } }; f.save()
    const p = JSON.parse(hprof("plan", f.file, "dev", "--json").stdout)
    expect(hprof("apply", f.file, "dev").status).toBe(0)
    const nativeFile = path.join(p.privateRoot, "settings.json"); const original = fs.readFileSync(nativeFile)
    fs.writeFileSync(path.join(p.privateRoot, "auth.json"), "fixture-only")
    fs.symlinkSync(path.join(f.root, "manual"), path.join(p.privateRoot, "user-link"), linkType)
    f.data.profiles.dev.settings.pi.defaultModel = "fixture-model-b"; f.save()
    const changed = hprof("apply", f.file, "dev")
    expect(changed.status).toBe(1); expect(changed.stderr).toMatch(/settings contract changed.*remove/)
    expect(fs.readFileSync(nativeFile)).toEqual(original)
    expect(hprof("remove", f.file, "dev").status).toBe(0); expect(hprof("apply", f.file, "dev").status).toBe(0)
    expect(JSON.parse(fs.readFileSync(nativeFile, "utf8")).defaultModel).toBe("fixture-model-b")
    expect(fs.readFileSync(path.join(p.privateRoot, "auth.json"), "utf8")).toBe("fixture-only")
    expect(fs.lstatSync(path.join(p.privateRoot, "user-link")).isSymbolicLink()).toBe(true)
  }, 30_000)
})

describe("generated contributions outside the plan id", () => {
  test("changed generated content for an existing generation is refused, never silently reused", async () => {
    const f = fixture(); const p = await current(f)
    await run(applyView({ ...p, generated: [{ relative: "hprof-mcp.mjs", content: "v1\n" }] }, replan(f)))
    expect((await run(applyView({ ...p, generated: [{ relative: "hprof-mcp.mjs", content: "v1\n" }] }, replan(f)))).unchanged).toBe(true)
    for (const generated of [[{ relative: "hprof-mcp.mjs", content: "v2\n" }], [], [{ relative: "hprof-mcp.mjs", content: "v1\n" }, { relative: "extra.json", content: "{}" }]]) {
      expect(await failure(applyView({ ...p, generated }, replan(f)))).toBe("VIEW_SETTINGS_CHANGED: generated files changed for this plan; remove view explicitly first")
    }
    await run(removeView(p))
    expect((await run(applyView({ ...p, generated: [{ relative: "hprof-mcp.mjs", content: "v2\n" }] }, replan(f)))).unchanged).toBe(false)
  })
})
