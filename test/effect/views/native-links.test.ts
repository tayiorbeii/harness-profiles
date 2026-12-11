// Owned native links (e.g. Codex auth.json → base) and the one nested generated file
// (.claude-plugin/plugin.json), through the public view transactions.
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"
import type { Plan } from "../../../src/domain/plan.ts"
import { applyView, recoverView, removeView, validGeneratedFiles, validNativeLinks, type ViewPlan } from "../../../src/views/transactions.ts"
import { fixture } from "../domain/fixture.ts"
import { current, failure, run } from "./helpers.ts"

const PLUGIN = { relative: ".claude-plugin/plugin.json", content: '{ "name": "hprof-dev" }\n' }

const setup = async () => {
  const f = fixture()
  const base = path.join(f.root, "base-home")
  fs.mkdirSync(base)
  fs.writeFileSync(path.join(base, "auth.json"), '{"OPENAI_API_KEY":"FAKE"}')
  const plan = await current(f)
  const withLinks = (target = path.join(base, "auth.json"), id = plan.id): ViewPlan & Plan =>
    ({ ...plan, id, generated: [PLUGIN], nativeLinks: [{ relative: "auth.json", target }] })
  return { f, base, plan, withLinks, link: path.join(plan.privateRoot, "auth.json") }
}
const apply = (plan: ViewPlan) => applyView(plan, Effect.succeed({ id: plan.id }))

describe("owned native links and nested generated files", () => {
  test("names are validated: one allowlisted nested path; links are single names with absolute targets", () => {
    expect(validGeneratedFiles([PLUGIN])).toBe(true)
    expect(validGeneratedFiles([{ relative: ".claude-plugin/other.json", content: "" }])).toBe(false)
    expect(validGeneratedFiles([{ relative: "nested/plugin.json", content: "" }])).toBe(false)
    expect(validNativeLinks([{ relative: "auth.json", target: "/abs/auth.json" }])).toBe(true)
    for (const bad of [{ relative: "../auth.json", target: "/a" }, { relative: "settings.json", target: "/a" }, { relative: "auth.json", target: "rel" }]) {
      expect(validNativeLinks([bad])).toBe(false)
    }
  })

  test("apply creates the link and nested manifest; re-apply is unchanged; remove unlinks only, target kept", async () => {
    const { base, withLinks, link } = await setup()
    const plan = withLinks()
    const applied = await run(apply(plan))
    expect(fs.readlinkSync(link)).toBe(path.join(base, "auth.json"))
    expect(fs.readFileSync(path.join(applied.generation, ".claude-plugin/plugin.json"), "utf8")).toBe(PLUGIN.content)
    const receipt = JSON.parse(fs.readFileSync(path.join(path.dirname(plan.privateRoot), "receipt.json"), "utf8"))
    expect(receipt.nativeEntries["auth.json"]).toEqual({ kind: "link", target: path.join(base, "auth.json") })
    expect((await run(apply(plan))).unchanged).toBe(true)
    await run(removeView(plan))
    expect(fs.existsSync(link)).toBe(false)
    expect(fs.existsSync(applied.generation)).toBe(false)
    expect(fs.readFileSync(path.join(base, "auth.json"), "utf8")).toBe('{"OPENAI_API_KEY":"FAKE"}')
  })

  test("a regular file where our link was is drift: apply and remove refuse and keep it", async () => {
    const { withLinks, link } = await setup()
    const plan = withLinks()
    await run(apply(plan))
    fs.unlinkSync(link)
    fs.writeFileSync(link, '{"OPENAI_API_KEY":"PRIVATE"}')
    expect(await failure(apply({ ...plan, id: `${plan.id}-next` }))).toMatch(/^VIEW_DRIFT: owned entry drift: auth.json/)
    expect(await failure(removeView(plan))).toMatch(/^VIEW_DRIFT/)
    expect(fs.readFileSync(link, "utf8")).toContain("PRIVATE")
  })

  test("an unowned file at the link path is never replaced; a changed link target needs explicit removal", async () => {
    const { withLinks, link, f, plan } = await setup()
    // An existing view (e.g. a v1 isolated profile) whose private root holds its own auth.json.
    await run(apply(plan))
    fs.writeFileSync(link, "preexisting private identity")
    expect(await failure(apply(withLinks(undefined, "shared")))).toMatch(/^VIEW_UNOWNED: unowned native auth.json/)
    expect(fs.readFileSync(link, "utf8")).toBe("preexisting private identity")
    fs.rmSync(link)
    await run(apply(withLinks(undefined, "shared")))
    const moved = path.join(f.root, "other-home", "auth.json")
    expect(await failure(apply(withLinks(moved, "changed")))).toMatch(/^VIEW_SETTINGS_CHANGED: native link contract changed/)
  })

  test("a failed commit is recovered: the created link and nested manifest are undone, the target untouched", async () => {
    const { base, withLinks, link } = await setup()
    const plan = withLinks()
    const failing = { fs: { rename: (from: string, to: string) => from.endsWith("receipt.json.next") ? Effect.die("injected crash before commit") : Effect.die(`unexpected rename ${to}`) } }
    await run(Effect.exit(apply(plan)), failing as any)
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    const root = path.dirname(plan.privateRoot)
    expect(fs.existsSync(path.join(root, "journal.json"))).toBe(true)
    expect(await run(recoverView(plan))).toEqual({ recovered: true, committed: false })
    expect(fs.existsSync(link)).toBe(false)
    expect(fs.existsSync(path.join(root, "generations", plan.id))).toBe(false)
    expect(fs.existsSync(path.join(root, "journal.json"))).toBe(false)
    expect(fs.readFileSync(path.join(base, "auth.json"), "utf8")).toBe('{"OPENAI_API_KEY":"FAKE"}')
    // A clean apply afterwards works.
    await run(apply(plan))
    expect(fs.readlinkSync(link)).toBe(path.join(base, "auth.json"))
  })

  test("recovery never removes a link that a native process already replaced", async () => {
    const { withLinks, link } = await setup()
    const plan = withLinks()
    const failing = { fs: { rename: (from: string) => from.endsWith("receipt.json.next") ? Effect.die("crash") : Effect.die("unexpected") } }
    await run(Effect.exit(apply(plan)), failing as any)
    fs.unlinkSync(link)
    fs.writeFileSync(link, "native wrote this")
    expect(await failure(recoverView(plan))).toMatch(/^VIEW_DRIFT/)
    expect(fs.readFileSync(link, "utf8")).toBe("native wrote this")
  })

  test("an unowned entry inside the nested plugin directory is drift", async () => {
    const { withLinks } = await setup()
    const plan = withLinks()
    const applied = await run(apply(plan))
    fs.writeFileSync(path.join(applied.generation, ".claude-plugin", "extra.json"), "{}")
    expect(await failure(removeView(plan))).toMatch(/^VIEW_DRIFT: unowned generation entry: .claude-plugin\/extra.json/)
  })
})
