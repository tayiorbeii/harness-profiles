import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"
import { PI_HOST_FILE, PI_RUNTIME_SETTINGS_DIRECTORY } from "../../../src/native/pi/context-host.ts"
import { applyView, removeView } from "../../../src/views/transactions.ts"
import { fixture } from "../domain/fixture.ts"
import { current, failure, realFs, run } from "./helpers.ts"

const setup = async () => {
  const f = fixture()
  const p = { ...await current(f), generated: [{ relative: PI_HOST_FILE, content: "// fixture sdk-host" }] }
  const replan = Effect.succeed({ id: p.id })
  await run(applyView(p, replan))
  const managed = path.join(p.privateRoot, "settings.json")
  const runtime = path.join(p.privateRoot, PI_RUNTIME_SETTINGS_DIRECTORY, "settings.json")
  const original = fs.readFileSync(managed, "utf8")
  const legacy = JSON.stringify({ ...JSON.parse(original), lastChangelogVersion: "1.4.0" }, null, 2) + "\n"
  fs.writeFileSync(managed, legacy)
  return { f, p, replan, managed, runtime, original, legacy }
}

describe("Pi SDK-host native settings separation", () => {
  test("legacy changelog-only writes migrate without losing native state or rewriting receipts", async () => {
    const s = await setup()
    const receipt = path.join(path.dirname(s.p.privateRoot), "receipt.json")
    const recorded = fs.readFileSync(receipt, "utf8")
    expect((await run(applyView(s.p, s.replan))).unchanged).toBe(true)
    expect(fs.readFileSync(s.managed, "utf8")).toBe(s.original)
    expect(fs.readFileSync(s.runtime, "utf8")).toBe(s.legacy)
    expect(fs.readFileSync(receipt, "utf8")).toBe(recorded)
    expect((await run(applyView(s.p, s.replan))).unchanged).toBe(true)
    await run(removeView(s.p))
    expect(fs.readFileSync(s.runtime, "utf8")).toBe(s.legacy)
  })

  test("controlled settings edits and invalid changelog values still refuse drift", async () => {
    for (const change of [{ defaultModel: "other" }, { skills: ["/unexpected"] }, { lastChangelogVersion: {} }]) {
      const s = await setup()
      const changed = JSON.stringify({ ...JSON.parse(s.legacy), ...change })
      fs.writeFileSync(s.managed, changed)
      expect(await failure(applyView(s.p, s.replan))).toBe("VIEW_DRIFT: owned entry drift: settings.json")
      expect(fs.readFileSync(s.managed, "utf8")).toBe(changed)
      expect(fs.existsSync(s.runtime)).toBe(false)
    }
  })

  test("a conflicting native runtime file is never overwritten", async () => {
    const s = await setup()
    fs.mkdirSync(path.dirname(s.runtime))
    fs.writeFileSync(s.runtime, '{"theme":"keep"}')
    expect(await failure(applyView(s.p, s.replan))).toContain("VIEW_DRIFT")
    expect(fs.readFileSync(s.runtime, "utf8")).toBe('{"theme":"keep"}')
    expect(fs.readFileSync(s.managed, "utf8")).toBe(s.legacy)
  })

  test("symlinked runtime directories and tampered generations are refused before migration", async () => {
    const linked = await setup()
    const outside = path.join(linked.f.root, "outside"); fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.dirname(linked.runtime), process.platform === "win32" ? "junction" : "dir")
    expect(await failure(applyView(linked.p, linked.replan))).toContain("VIEW_UNSAFE_PATH")
    expect(fs.readdirSync(outside)).toEqual([])
    expect(fs.readFileSync(linked.managed, "utf8")).toBe(linked.legacy)
    const tampered = await setup()
    const original = path.join(path.dirname(tampered.p.privateRoot), "generations", tampered.p.id, "settings.json")
    fs.writeFileSync(original, "{}")
    expect(await failure(applyView(tampered.p, tampered.replan))).toContain("VIEW_DRIFT")
    expect(fs.existsSync(tampered.runtime)).toBe(false)
    expect(fs.readFileSync(tampered.managed, "utf8")).toBe(tampered.legacy)
  })

  test("a native change after backup is not overwritten by restoration", async () => {
    const s = await setup()
    const changed = '{"user":"keep concurrent change"}'
    expect(await failure(applyView(s.p, s.replan), { fs: {
      writeFile: (file, ...args) => realFs.writeFile(file, ...args).pipe(Effect.tap(Effect.sync(() => {
        if (file === s.runtime) fs.writeFileSync(s.managed, changed)
      })))
    } })).toContain("VIEW_DRIFT: settings changed during Pi startup migration")
    expect(fs.readFileSync(s.managed, "utf8")).toBe(changed)
    expect(fs.readFileSync(s.runtime, "utf8")).toBe(s.legacy)
  })

  test("checked at three interruption points: backup precedes restoration and retry preserves both states", async () => {
    // Counterexample: restoring first loses the only changelog marker if interrupted before backup.
    const broken = { native: {}, backup: undefined }
    expect(JSON.stringify(broken).includes("lastChangelogVersion")).toBe(false)
    for (const point of ["after-backup", "before-restore", "after-restore"]) {
      const s = await setup()
      await expect(run(applyView(s.p, s.replan), { fs: {
        writeFile: (file, ...args) => realFs.writeFile(file, ...args).pipe(Effect.flatMap(() =>
          file === s.runtime && point === "after-backup" ? Effect.die("interrupted after backup") : Effect.void)),
        rename: (from, to) => to !== s.managed ? realFs.rename(from, to)
          : point === "before-restore" ? Effect.die("interrupted before restore")
          : realFs.rename(from, to).pipe(Effect.flatMap(() => Effect.die("interrupted after restore")))
      } })).rejects.toThrow()
      expect(fs.readFileSync(s.runtime, "utf8")).toBe(s.legacy)
      await run(applyView(s.p, s.replan))
      expect(fs.readFileSync(s.managed, "utf8")).toBe(s.original)
      expect(fs.readFileSync(s.runtime, "utf8")).toBe(s.legacy)
    }
  })
})
