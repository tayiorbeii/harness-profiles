// The agreed UI Expert journey on the compiled artifact. This tests the tool
// contract an assistant uses, not a paid/live LLM's ability to follow the skill.
import { expect, test } from "bun:test"
import * as fs from "node:fs"
import * as path from "node:path"
import { fixture } from "../domain/fixture.ts"
import { native } from "../launch/helpers.ts"
import { parseFrontmatter } from "../../../src/domain/skills.ts"
import { Result } from "effect"

const ui = ["frontend-design", "refactoring-ui", "ux-heuristics", "web-design-guidelines", "ui-ux-polish", "design-everyday-things", "microinteractions", "design", "figma", "vercel-react-best-practices", "vercel-composition-patterns", "tanstack-integration", "prototype", "grilling-frontend-prototyping", "proofshot"]
const root = path.resolve(import.meta.dir, "../../..")

test("compiled UI Expert: discover → approved create/edit → alias/model launch → optional unlink → local Git → clone/setup → delete", () => {
  const f = fixture()
  native(f, `console.log(JSON.stringify({cwd:process.cwd(),argv:process.argv.slice(2)}))`)
  const binary = path.join(f.root, process.platform === "win32" ? "hprof.exe" : "hprof")
  const built = Bun.spawnSync([process.execPath, path.join(root, "scripts/build.ts"), "--outfile", binary], { cwd: root, stdout: "pipe", stderr: "pipe" })
  expect(built.exitCode, built.stderr.toString()).toBe(0)
  const cli = (args: string[], cwd = f.root) => {
    const r = Bun.spawnSync([binary, ...args], { cwd, env: { ...process.env, HPROF_HOST: "test-workspace", HPROF_CONFIG: path.join(f.root, "registration.json") }, stdout: "pipe", stderr: "pipe" })
    expect(r.exitCode, r.stderr.toString()).toBe(0)
    return r.stdout.toString()
  }
  const json = (args: string[]) => JSON.parse(cli([...args, "--json"]))
  const skill = cli(["assistant-skill"])
  expect(Result.isSuccess(parseFrontmatter(skill))).toBe(true)
  expect(skill.trimEnd()).toBe(fs.readFileSync(path.join(root, "skills/hprof/SKILL.md"), "utf8").trimEnd())
  const defaults = path.join(f.root, "defaults"); fs.mkdirSync(defaults)
  for (const id of ui) {
    f.skill(`ui/${id}`)
    fs.symlinkSync(path.join(f.root, "ui", id), path.join(defaults, id), "dir")
  }
  const discovered = json(["discover", "--only-supplied", "--root", defaults])
  expect(discovered.skills.map((s: any) => s.name).sort()).toEqual([...ui].sort())
  const proposed = structuredClone(f.data)
  for (const id of ui) {
    proposed.sources[`ui-${id}`] = { root: path.join(f.root, "ui", id), origin: "manual", owner: "external" }
    proposed.bindings[id] = { source: `ui-${id}`, path: "." }
  }
  proposed.profiles["ui-expert"] = { purpose: "UI expert", cwd: ".", aliases: ["ui-review"], agents: { pi: "strict" }, add: ui, exclude: ["alpha", "beta"] }
  const file = path.join(f.root, "proposal.json")
  const save = () => fs.writeFileSync(file, JSON.stringify(proposed))
  save()
  const registration = path.join(f.root, "registration.json")
  const registrationBytes = () => fs.existsSync(registration) ? fs.readFileSync(registration, "utf8") : null
  const configure = () => {
    const before = registrationBytes()
    const p = json(["configure", f.file, "--proposal", file])
    expect(registrationBytes()).toBe(before)
    return p
  }
  let p = configure()
  expect(registrationBytes()).toBeNull()
  expect(p.registration.action).toBe("register")
  expect(p.profiles.find((p: any) => p.id === "ui-expert").selected.map((s: any) => s.id).sort()).toEqual([...ui].sort())
  json(["configure", f.file, "--proposal", file, "--apply", "--expect", p.previewId])
  expect(JSON.parse(registrationBytes()!)).toEqual({ version: 1, manifest: f.file })
  expect(configure().profiles.every((p: any) => p.action === "unchanged")).toBe(true)
  // Editing uses the same approval surface, and slash-containing saved defaults survive.
  proposed.profiles["ui-expert"].settings = { pi: { defaultModel: "provider/vendor/default" } }; save()
  p = configure()
  json(["configure", f.file, "--proposal", file, "--apply", "--expect", p.previewId])
  expect(configure().registration).toMatchObject({ action: "unchanged", registered: true })
  const launched = JSON.parse(cli(["ui-review", "pi", "--model", "provider/vendor/override"], path.join(f.root, "work")))
  expect(launched.cwd).toBe(path.join(f.root, "work"))
  expect(launched.argv.slice(-2)).toEqual(["--model", "provider/vendor/override"])
  expect(launched.argv.filter((v: string) => v === "--skill")).toHaveLength(ui.length)
  expect(JSON.parse(fs.readFileSync(f.file, "utf8")).profiles["ui-expert"].settings.pi.defaultModel).toBe("provider/vendor/default")
  const cleanup = ["cleanup", f.file, "ui-expert", "--only-supplied", "--root", defaults]
  p = json(cleanup)
  expect(fs.readdirSync(defaults)).toHaveLength(ui.length)
  json([...cleanup, "--apply", "--expect", p.previewId])
  expect(fs.readdirSync(defaults)).toEqual([])
  for (const id of ui) expect(fs.existsSync(path.join(f.root, "ui", id, "SKILL.md"))).toBe(true)
  const repo = path.join(f.root, "configuration")
  p = json(["repo-init", f.file, repo])
  json(["repo-init", f.file, repo, "--apply", "--expect", p.previewId])
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" }); expect(r.exitCode, r.stderr.toString()).toBe(0); return r.stdout.toString()
  }
  git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid")
  p = json(["repo-checkpoint", repo])
  json(["repo-checkpoint", repo, "--apply", "--expect", p.previewId, "--message", "Save UI Expert"])
  const clone = path.join(f.root, "cloned")
  git("clone", repo, clone)
  const setup = ["setup", path.join(clone, "profiles.json"), "--only-supplied", "--root", path.join(f.root, "ui"), "--state-root", path.join(f.root, "other-state"), ...["authored", "manual", "managed"].flatMap((id) => ["--source", `${id}=${path.join(f.root, id)}`])]
  p = json(setup)
  expect(p.valid, JSON.stringify(p.problems)).toBe(true)
  const bindings = path.join(clone, "machine.local.json")
  json([...setup, "--apply", "--expect", p.previewId, "--write", bindings])
  expect(json(["--bindings", bindings, "resolve", path.join(clone, "profiles.json"), "ui-expert"]).selected.map((s: any) => s.id).sort()).toEqual([...ui].sort())
  delete proposed.profiles["ui-expert"]; save()
  p = json(["configure", f.file, "--proposal", file])
  json(["configure", f.file, "--proposal", file, "--apply", "--expect", p.previewId])
  for (const id of ui) expect(fs.existsSync(path.join(f.root, "ui", id, "SKILL.md"))).toBe(true)
  expect(fs.readdirSync(defaults)).toEqual([]) // deleting the profile does not restore default discovery
  expect(json(["resolve", f.file, "dev"]).selected.map((s: any) => s.id)).toEqual(["alpha", "gamma"])
}, 120_000)
