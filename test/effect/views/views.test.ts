// Port of test/views.test.js: owned-view apply/remove/recover/rollback at the
// public domain seam (src/views/transactions.ts) and the CLI subcommands.
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { systemError } from "effect/PlatformError"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { withLock } from "../../../src/views/lock.ts"
import { applyView, recoverView, removeView, rollbackView, viewLocation } from "../../../src/views/transactions.ts"
import { fixture } from "../domain/fixture.ts"
import { crash, current, failure, hprof, linkType, realFs, replan, run } from "./helpers.ts"

describe("owned views", () => {
  test("apply twice uses canonical links; remove twice preserves sources and native/user state", async () => {
    const f = fixture(); const p = await current(f)
    const first = await run(applyView(p, replan(f)))
    expect((await run(applyView(p, replan(f)))).unchanged).toBe(true)
    const link = path.join(first.generation, "skills/alpha")
    expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(path.join(f.root, "authored/alpha")))
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    fs.writeFileSync(path.join(p.privateRoot, "auth.json"), "fixture-auth"); fs.mkdirSync(path.join(p.privateRoot, "sessions"))
    fs.symlinkSync(path.join(f.root, "manual"), path.join(p.privateRoot, "user-link"), linkType)
    expect((await run(removeView(p))).removed).toBe(true); await run(removeView(p))
    expect(fs.readFileSync(path.join(p.privateRoot, "auth.json"), "utf8")).toBe("fixture-auth")
    expect(fs.lstatSync(path.join(p.privateRoot, "user-link")).isSymbolicLink()).toBe(true)
    expect(fs.existsSync(path.join(f.root, "authored/alpha/SKILL.md"))).toBe(true)
  })

  test("CLI removes owned dangling references even if a source was deleted", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f)))
    fs.rmSync(path.join(f.root, "authored/alpha"), { recursive: true })
    expect(hprof("remove", f.file, "dev")).toEqual({ status: 0, stdout: "removed owned view entries; unowned native state preserved\n", stderr: "" })
    expect(hprof("remove", f.file, "dev", "--json").status).toBe(0)
  })

  test("retargeted links, generated settings drift and unowned real dirs are refused", async () => {
    const f = fixture(); const p = await current(f); const a = await run(applyView(p, replan(f)))
    const link = path.join(a.generation, "skills/alpha")
    fs.unlinkSync(link); fs.symlinkSync(path.join(f.root, "manual/beta"), link, linkType)
    expect(await failure(applyView(p, replan(f)))).toBe("VIEW_DRIFT: owned entry drift: skills/alpha")
    expect(await failure(removeView(p))).toMatch(/drift/); expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    fs.unlinkSync(link); fs.mkdirSync(link); expect(await failure(removeView(p))).toMatch(/drift/); fs.rmdirSync(link)
    fs.symlinkSync(p.selected[0]!.path, link, linkType)
    fs.writeFileSync(path.join(p.privateRoot, "settings.json"), "{}")
    expect(await failure(applyView(p, replan(f)))).toBe("VIEW_DRIFT: owned entry drift: settings.json")
  })

  test("stale plan, symlink-parent escape, unowned native settings and lock conflicts", async () => {
    const f = fixture(); const p = await current(f); f.data.profiles.dev.add = []; f.save()
    expect(await failure(applyView(p, replan(f)))).toBe("VIEW_STALE_PLAN: stale plan; regenerate after manifest/source/path changes")
    const q = await current(f)
    await run(applyView(q, replan(f))); await run(removeView(q)) // owned view, no owned native settings
    fs.writeFileSync(path.join(q.privateRoot, "settings.json"), '{"user":"owned"}')
    expect(await failure(applyView(q, replan(f)))).toBe("VIEW_UNOWNED: unowned native settings.json")
    expect(fs.readFileSync(path.join(q.privateRoot, "settings.json"), "utf8")).toBe('{"user":"owned"}')
    fs.unlinkSync(path.join(q.privateRoot, "settings.json"))
    await run(applyView(q, replan(f)))
    const root = viewLocation(q)
    const conflict = await run(withLock(root, Effect.sync(() => hprof("apply", f.file, "dev"))))
    expect(conflict).toEqual({ status: 1, stdout: "", stderr: "hprof: error[VIEW_LOCKED]: view locked; use recover only after the owning process exits\n" })
    expect(fs.existsSync(path.join(root, ".lock"))).toBe(false)
    fs.renameSync(path.join(root, "generations"), path.join(root, "saved"))
    fs.symlinkSync(path.join(f.root, "manual"), path.join(root, "generations"), linkType)
    expect(await failure(removeView(q))).toMatch(/^VIEW_UNSAFE_PATH: unsafe directory\/symlink parent: .*generations$/)
  })

  test("rollback changes only the owned selection pointer, never upstream bytes or native sessions", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f)))
    f.data.profiles.dev.add = []; f.save(); const q = await current(f); await run(applyView(q, replan(f)))
    fs.writeFileSync(path.join(p.privateRoot, "auth.json"), "unchanged")
    const source = path.join(f.root, "authored/alpha/SKILL.md"); fs.appendFileSync(source, "\nUpdated upstream")
    expect((await run(rollbackView(q))).current).toBe(p.id)
    expect(fs.readFileSync(source, "utf8")).toMatch(/Updated upstream/)
    expect(fs.readFileSync(path.join(p.privateRoot, "auth.json"), "utf8")).toBe("unchanged")
    const receipt = JSON.parse(fs.readFileSync(path.join(viewLocation(q), "receipt.json"), "utf8"))
    expect([receipt.current, receipt.previous]).toEqual([p.id, q.id])
    expect(JSON.parse(hprof("rollback", f.file, "dev", "--json").stdout).current).toBe(q.id)
  })

  test("crash after generation staging preserves old view and recovers only owned partial generation", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f))); f.data.profiles.dev.add = []; f.save()
    expect(crash("apply", f.file, "rename", "receipt.json.next", 72)).toBe(72)
    const root = viewLocation(p)
    for (const file of [".lock", "journal.json", "receipt.json.next"]) expect(fs.existsSync(path.join(root, file))).toBe(true)
    const q = await current(f)
    expect(hprof("apply", f.file, "dev").stderr).toMatch(/locked/)
    expect(await run(recoverView(q))).toEqual({ recovered: true, committed: false })
    expect(fs.existsSync(path.join(root, "generations", p.id))).toBe(true)
    expect(fs.existsSync(path.join(root, "generations", q.id))).toBe(false)
    expect((await run(applyView(q, replan(f)))).unchanged).toBe(false)
    expect((await run(recoverView(q))).recovered).toBe(false)
  })

  test("generation skills-parent retargeting and unowned child are preserved", async () => {
    const f = fixture(); const p = await current(f); const a = await run(applyView(p, replan(f)))
    const skills = path.join(a.generation, "skills"); fs.renameSync(skills, `${skills}-saved`)
    fs.symlinkSync(path.join(f.root, "authored"), skills, linkType)
    expect(await failure(removeView(p))).toBe("VIEW_DRIFT: skills directory drift")
    expect(fs.existsSync(path.join(f.root, "authored/alpha/SKILL.md"))).toBe(true)
    fs.unlinkSync(skills); fs.renameSync(`${skills}-saved`, skills)
    fs.writeFileSync(path.join(skills, "unowned"), "keep")
    expect(await failure(removeView(p))).toBe("VIEW_DRIFT: unowned skill entry: unowned")
    expect(fs.readFileSync(path.join(skills, "unowned"), "utf8")).toBe("keep")
  })

  test("interrupted removal resumes from journal without touching native secrets", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f)))
    fs.writeFileSync(path.join(p.privateRoot, "auth.json"), "fixture")
    expect(crash("remove", f.file, "remove", path.join("skills", "alpha"), 73)).toBe(73)
    expect(JSON.parse(fs.readFileSync(path.join(viewLocation(p), "journal.json"), "utf8")).kind).toBe("remove")
    expect(await run(recoverView(p))).toEqual({ recovered: true, committed: true })
    await run(removeView(p))
    expect(fs.readFileSync(path.join(p.privateRoot, "auth.json"), "utf8")).toBe("fixture")
  })

  test("recovery refuses a retargeted generations parent before touching partial work", async () => {
    const f = fixture(); const p = await current(f)
    const denied = { host: { linkDirectory: () => Effect.fail(permissionDenied()) } }
    expect(await failure(applyView(p, replan(f)), denied)).toMatch(/^VIEW_LINK_UNSUPPORTED: .*no copy fallback \(PermissionDenied\)/)
    const gens = path.join(viewLocation(p), "generations"); const elsewhere = path.join(f.root, "elsewhere")
    fs.renameSync(gens, elsewhere); fs.symlinkSync(elsewhere, gens, linkType)
    expect(await failure(recoverView(p))).toMatch(/unsafe directory/)
    expect(fs.existsSync(path.join(elsewhere, p.id, "settings.json"))).toBe(true)
  })

  test("unowned generation collision is refused before claiming recovery ownership", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f))); await run(removeView(p))
    const dir = path.join(viewLocation(p), "generations", p.id); fs.mkdirSync(dir)
    expect(await failure(applyView(p, replan(f)))).toMatch(/^VIEW_UNOWNED: unowned generation collision/)
    expect(fs.existsSync(path.join(viewLocation(p), "journal.json"))).toBe(false)
    await run(recoverView(p)); expect(fs.statSync(dir).isDirectory()).toBe(true)
  })

  test("stale recovery never deletes a replacement live writer lock (B1)", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f)))
    const lock = path.join(viewLocation(p), ".lock")
    fs.writeFileSync(lock, JSON.stringify({ pid: 999999, host: os.hostname(), token: "dead-writer" }))
    const live = JSON.stringify({ pid: process.pid, host: os.hostname(), token: "writer-a-live" })
    let injected = false
    const readFile = (file: string) => Effect.tap(realFs.readFile(file), () =>
      !injected && file === lock ? Effect.sync(() => { injected = true; fs.unlinkSync(lock); fs.writeFileSync(lock, live, { flag: "wx" }) }) : Effect.void)
    expect(await failure(recoverView(p), { fs: { readFile } })).toBe("VIEW_LOCK_CHANGED: lock changed during recovery; retry from current state")
    expect(injected).toBe(true)
    expect(fs.readFileSync(lock, "utf8")).toBe(live)
    expect(fs.existsSync(path.join(viewLocation(p), ".lock.takeover"))).toBe(false)
  })

  test("takeover gate excludes a second recovery and is released only after primary acquisition", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f)))
    const root = viewLocation(p); const lock = path.join(root, ".lock"); const gate = path.join(root, ".lock.takeover")
    fs.writeFileSync(lock, JSON.stringify({ pid: 999999, host: os.hostname(), token: "dead" }))
    let nested = ""; let lockAtGateRelease: boolean | undefined
    const services = {
      fs: {
        writeFile: (file: string, data: Uint8Array, options?: any) =>
          Effect.tap(realFs.writeFile(file, data, options), () =>
            file === gate && !nested ? Effect.promise(async () => { nested = await failure(recoverView(p)) }) : Effect.void),
        remove: (file: string, options?: any) => {
          if (file === gate) lockAtGateRelease = fs.existsSync(lock)
          return realFs.remove(file, options)
        }
      }
    }
    expect(await run(recoverView(p), services)).toEqual({ recovered: false })
    expect(nested).toMatch(/^VIEW_TAKEOVER_GATE_HELD: .*takeover gate held/)
    expect(lockAtGateRelease).toBe(true) // our primary lock existed when the gate was dropped
    expect(fs.existsSync(lock)).toBe(false); expect(fs.existsSync(gate)).toBe(false)
  })

  test("ordinary writer winning primary acquisition is preserved; interrupted takeover gates fail closed", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f)))
    const root = viewLocation(p); const lock = path.join(root, ".lock"); const gate = path.join(root, ".lock.takeover")
    const dead = JSON.stringify({ pid: 999999, host: os.hostname(), token: "dead" })
    const live = JSON.stringify({ pid: process.pid, host: os.hostname(), token: "ordinary-writer" })
    fs.writeFileSync(lock, dead)
    const remove = (file: string, options?: any) =>
      Effect.tap(realFs.remove(file, options), () => file === lock ? Effect.sync(() => fs.writeFileSync(lock, live, { flag: "wx" })) : Effect.void)
    expect(await failure(recoverView(p), { fs: { remove } })).toMatch(/^VIEW_LOCKED/)
    expect(fs.readFileSync(lock, "utf8")).toBe(live); expect(fs.existsSync(gate)).toBe(false)
    fs.writeFileSync(lock, dead); fs.writeFileSync(gate, dead)
    expect(await failure(recoverView(p))).toMatch(/operator inspection/)
    expect(fs.readFileSync(lock, "utf8")).toBe(dead); expect(fs.readFileSync(gate, "utf8")).toBe(dead)
  })

  test("a live or unknown lock owner is never taken over", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f)))
    const lock = path.join(viewLocation(p), ".lock")
    const alive = JSON.stringify({ pid: process.pid, host: os.hostname(), token: "me" })
    fs.writeFileSync(lock, alive)
    expect(await failure(recoverView(p))).toBe("VIEW_LOCK_OWNER_ALIVE: lock owner still alive")
    fs.writeFileSync(lock, JSON.stringify({ pid: 999999, host: "another-host", token: "x" }))
    expect(await failure(recoverView(p))).toBe("VIEW_LOCK_OWNER_UNKNOWN: lock owner unknown; do not remove")
    fs.writeFileSync(lock, "not json")
    expect(await failure(recoverView(p))).toBe("VIEW_LOCK_OWNER_UNKNOWN: lock owner unknown; do not remove")
    fs.writeFileSync(lock, JSON.stringify({ pid: 999999, host: os.hostname(), token: "x" }))
    expect(await failure(recoverView(p), { host: { processState: () => Effect.succeed("unknown" as const) } })).toMatch(/liveness unknown/)
    expect(fs.existsSync(lock)).toBe(true)
  })

  test("owner-aware removal tolerates already missing generated entries but never modified ones", async () => {
    const f = fixture(); const p = await current(f); await run(applyView(p, replan(f)))
    fs.unlinkSync(path.join(p.privateRoot, "settings.json"))
    expect((await run(removeView(p))).removed).toBe(true); expect((await run(removeView(p))).removed).toBe(true)
  })

  test("link denial has no copied fallback; recover cleans only expected work", async () => {
    const f = fixture(); const p = await current(f)
    const denied = { host: { linkDirectory: () => Effect.fail(permissionDenied()) } }
    expect(await failure(applyView(p, replan(f)), denied)).toMatch(/no copy fallback/)
    const dir = path.join(viewLocation(p), "generations", p.id)
    expect(fs.readdirSync(path.join(dir, "skills"))).toEqual([]) // nothing copied in place of links
    expect(await run(recoverView(p))).toEqual({ recovered: true, committed: false })
    expect(fs.existsSync(dir)).toBe(false)
    expect((await run(applyView(p, replan(f)))).unchanged).toBe(false)
  })
})

const permissionDenied = () => systemError({ _tag: "PermissionDenied", module: "test", method: "linkDirectory" })
