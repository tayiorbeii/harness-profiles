// Parent audit D4 (E12, verified data loss): receipt/journal metadata must not
// route owned-view deletion outside the view. Public CLI regressions for
// `remove` and `recover` on both deletion routes (traversing generation id;
// native entry through a user symlink), plus parent-symlink controls.
import { describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { digest } from "../../../src/domain/paths.ts"
import { fixture } from "../domain/fixture.ts"
import { applyView, removeView } from "../../../src/views/transactions.ts"
import { current, failure, hprof, realFs, replan, run } from "./helpers.ts"

const SENTINEL = "outside owned view; must survive\n"

/** Apply the dev profile, then return its view paths and an outside directory holding a sentinel. */
const applied = async () => {
  const f = fixture()
  expect(hprof("apply", f.file, "dev").status).toBe(0)
  const p = await current(f)
  const view = path.dirname(p.privateRoot)
  const outside = path.join(f.root, "outside-owned-view")
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, "sentinel.txt"), SENTINEL)
  const receiptFile = path.join(view, "receipt.json")
  const receipt = JSON.parse(fs.readFileSync(receiptFile, "utf8"))
  return { f, p, view, outside, receiptFile, receipt }
}
const sentinelEntry = { "sentinel.txt": { kind: "file", hash: digest(SENTINEL) } }
const survived = (outside: string) => {
  expect(fs.readFileSync(path.join(outside, "sentinel.txt"), "utf8")).toBe(SENTINEL)
}

describe("receipt and journal paths stay inside the owned view", () => {
  test("traversing generation id in receipt.json: remove refuses and deletes nothing outside", async () => {
    const { f, outside, receiptFile, receipt } = await applied()
    receipt.generations[0].id = "../../../../../outside-owned-view"
    receipt.generations[0].entries = sentinelEntry
    fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2))
    const before = fs.readFileSync(receiptFile)
    const r = hprof("remove", f.file, "dev")
    survived(outside)
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/^hprof: error\[VIEW_METADATA_INVALID\]: unrecognized metadata: .*receipt\.json \(unsafe owned path/)
    expect(fs.readFileSync(receiptFile)).toEqual(before) // artifacts preserved for inspection
  })

  test("traversing generation id in a remove journal: recover refuses and deletes nothing outside", async () => {
    const { f, view, outside, receipt } = await applied()
    receipt.generations[0].id = "../../../../../outside-owned-view"
    receipt.generations[0].entries = sentinelEntry
    const journal = path.join(view, "journal.json")
    fs.writeFileSync(journal, JSON.stringify({ kind: "remove", receipt }, null, 2))
    const r = hprof("recover", f.file, "dev")
    survived(outside)
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/VIEW_METADATA_INVALID\]: unrecognized metadata: .*journal\.json \(unsafe owned path/)
    expect(fs.existsSync(journal)).toBe(true)
  })

  test("native entry through a user symlink in receipt.json: remove refuses; link and outside file survive", async () => {
    const { f, p, outside, receiptFile, receipt } = await applied()
    fs.symlinkSync(outside, path.join(p.privateRoot, "unowned-cache-link"), process.platform === "win32" ? "junction" : "dir")
    receipt.nativeEntries["unowned-cache-link/sentinel.txt"] = sentinelEntry["sentinel.txt"]
    fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2))
    const r = hprof("remove", f.file, "dev")
    survived(outside)
    expect(fs.lstatSync(path.join(p.privateRoot, "unowned-cache-link")).isSymbolicLink()).toBe(true)
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/VIEW_METADATA_INVALID\]: unrecognized metadata: .*receipt\.json \(unsafe owned path/)
  })

  test("native entry through a user symlink in an apply journal: recover refuses; outside file survives", async () => {
    const { f, p, view, outside, receipt } = await applied()
    fs.symlinkSync(outside, path.join(p.privateRoot, "unowned-cache-link"), process.platform === "win32" ? "junction" : "dir")
    const journal = path.join(view, "journal.json")
    const generation = { ...receipt.generations[0], id: "f".repeat(64) }
    fs.writeFileSync(journal, JSON.stringify({ generation, nativeCreated: false, nativeHash: digest("x"), receipt, nativeLinks: { "unowned-cache-link/sentinel.txt": { kind: "link", target: outside } } }, null, 2))
    const r = hprof("recover", f.file, "dev")
    survived(outside)
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/VIEW_METADATA_INVALID\]: unrecognized metadata: .*journal\.json \(unsafe owned path/)
  })

  test("pointer journals and current/previous pointers are checked too", async () => {
    const { f, view, receipt } = await applied()
    const journal = path.join(view, "journal.json")
    fs.writeFileSync(journal, JSON.stringify({ kind: "pointer", next: { ...receipt, current: "../escape" } }, null, 2))
    expect(hprof("recover", f.file, "dev").stderr).toMatch(/VIEW_METADATA_INVALID\]: .*journal\.json \(unsafe owned path/)
    fs.unlinkSync(journal)
    fs.writeFileSync(path.join(view, "receipt.json"), JSON.stringify({ ...receipt, previous: "a/b" }, null, 2))
    expect(hprof("rollback", f.file, "dev").stderr).toMatch(/VIEW_METADATA_INVALID\]: .*receipt\.json \(unsafe owned path/)
  })

  test("valid owned keys whose parent is a symlink are still refused by the link-parent guards", async () => {
    const { f, p, view, outside, receiptFile, receipt } = await applied()
    // Allowed nested generated key, but its parent directory is a link to the outside directory.
    const generation = receipt.generations[0]
    const dir = path.join(view, "generations", generation.id)
    fs.writeFileSync(path.join(outside, "plugin.json"), SENTINEL)
    fs.symlinkSync(outside, path.join(dir, ".claude-plugin"), process.platform === "win32" ? "junction" : "dir")
    generation.entries[".claude-plugin/plugin.json"] = { kind: "file", hash: digest(SENTINEL) }
    fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2))
    const r = hprof("remove", f.file, "dev")
    expect(r.status).toBe(1); expect(r.stderr).toMatch(/VIEW_DRIFT\]: generation directory drift: \.claude-plugin/)
    expect(fs.readFileSync(path.join(outside, "plugin.json"), "utf8")).toBe(SENTINEL)
    fs.unlinkSync(path.join(dir, ".claude-plugin")); delete generation.entries[".claude-plugin/plugin.json"]
    fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2))
    // The generations parent itself replaced by a link: safeDirectory refuses before any deletion.
    fs.renameSync(path.join(view, "generations"), path.join(f.root, "moved-generations"))
    fs.symlinkSync(path.join(f.root, "moved-generations"), path.join(view, "generations"), process.platform === "win32" ? "junction" : "dir")
    const parent = hprof("remove", f.file, "dev")
    expect(parent.status).toBe(1); expect(parent.stderr).toMatch(/VIEW_UNSAFE_PATH\]: unsafe directory\/symlink parent: .*generations/)
    expect(fs.existsSync(path.join(f.root, "moved-generations", generation.id, "settings.json"))).toBe(true)
    survived(outside)
    void p
  })

  test("apply validates the plan id and skill ids before routing anything", async () => {
    const f = fixture(); const p = await current(f)
    for (const plan of [{ ...p, id: "../../escape" }, { ...p, id: "a/b" }, { ...p, selected: [{ ...p.selected[0]!, id: "../x" }] }]) {
      expect(await failure(applyView(plan, replan(f)))).toBe("VIEW_UNSAFE_PATH: unsafe plan or skill id")
    }
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("native entries are only hprof's owned names and kinds: a tampered receipt cannot delete private user state", async () => {
    const { f, p, receiptFile, receipt } = await applied()
    const PRIVATE = "user-owned isolated auth; never hprof's\n"
    fs.writeFileSync(path.join(p.privateRoot, "auth.json"), PRIVATE)
    fs.writeFileSync(path.join(p.privateRoot, "sessions.json"), PRIVATE)
    for (const [key, entry] of [["auth.json", { kind: "file", hash: digest(PRIVATE) }], ["sessions.json", { kind: "file", hash: digest(PRIVATE) }], ["settings.json", { kind: "link", target: "/tmp" }]] as const) {
      fs.writeFileSync(receiptFile, JSON.stringify({ ...receipt, nativeEntries: { ...receipt.nativeEntries, [key]: entry } }, null, 2))
      const r = hprof("remove", f.file, "dev")
      expect(fs.readFileSync(path.join(p.privateRoot, "auth.json"), "utf8")).toBe(PRIVATE)
      expect(fs.readFileSync(path.join(p.privateRoot, "sessions.json"), "utf8")).toBe(PRIVATE)
      expect(r.status).toBe(1)
      expect(r.stderr).toMatch(/VIEW_METADATA_INVALID\]: unrecognized metadata: .*receipt\.json \(unsafe owned path/)
    }
  })

  test("apply refuses native links hprof does not own, so it never writes an unreadable receipt", async () => {
    const f = fixture(); const p = await current(f)
    expect(await failure(applyView({ ...p, nativeLinks: [{ relative: "sessions.json", target: "/tmp/x" }] }, replan(f)))).toBe("VIEW_UNSAFE_PATH: unsafe native link")
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  // An owned entry that was missing at verification and reappears before deletion (e.g. a native
  // process writing settings.json/auth.json mid-remove) is not hprof's verified file: never delete it.
  test("remove never deletes a native entry that appeared after verification", async () => {
    const f = fixture(); const p = await current(f)
    await run(applyView(p, replan(f)))
    const nativeFile = path.join(p.privateRoot, "settings.json")
    fs.unlinkSync(nativeFile) // owned but already missing: tolerated by remove
    const USER = "written by a native process after hprof verified the view\n"
    let planted = false
    const fsHooks = { remove: (file: string, options?: any) => {
      if (!planted) { planted = true; fs.writeFileSync(nativeFile, USER) }
      return realFs.remove(file, options)
    } }
    const outcome = await failure(removeView(p), { fs: fsHooks }).catch((e) => `succeeded: ${e}`)
    expect(planted).toBe(true)
    expect(fs.readFileSync(nativeFile, "utf8")).toBe(USER)
    expect(outcome).toBe("VIEW_DRIFT: owned entry drift: settings.json")
  })

  test("remove never deletes a generation entry that appeared after verification", async () => {
    const f = fixture(); const p = await current(f)
    const applied = await run(applyView(p, replan(f)))
    const late = path.join(applied.generation, "skills", "gamma")
    fs.unlinkSync(late) // owned link already missing: tolerated
    const USER = "user file placed at an owned name after verification\n"
    let planted = false
    const fsHooks = { remove: (file: string, options?: any) => {
      if (!planted) { planted = true; fs.writeFileSync(late, USER) }
      return realFs.remove(file, options)
    } }
    const outcome = await failure(removeView(p), { fs: fsHooks }).catch((e) => `succeeded: ${e}`)
    expect(planted).toBe(true)
    expect(fs.readFileSync(late, "utf8")).toBe(USER)
    expect(outcome).toBe("VIEW_DRIFT: owned entry drift: skills/gamma")
  })
})
