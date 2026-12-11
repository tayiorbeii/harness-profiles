// Phase 14 (E21, E23; A2-A7, A11-A12): shared read-only draft queue, advisory
// authoring destination, effective-source/count report and SKILL.md change
// observations from owned receipts. All through the public CLI seam.
import { describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fixture } from "../domain/fixture.ts"

const main = path.resolve(import.meta.dir, "../../../src/main.ts")
const hprof = (...args: Array<string>) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { cwd: os.tmpdir(), stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
const git = (cwd: string, ...args: Array<string>) =>
  Bun.spawnSync(["git", "-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
const tree = (dir: string) =>
  (fs.readdirSync(dir, { recursive: true }) as Array<string>).filter((f) => !f.startsWith(".git")).sort().map((f) => {
    const full = path.join(dir, f)
    const st = fs.lstatSync(full)
    return [f, st.isSymbolicLink() ? `-> ${fs.readlinkSync(full)}` : st.isDirectory() ? "<dir>" : fs.readFileSync(full, "utf8")]
  })

/** v2 fixture: `dev` names the authored source's draftRoot as its authoring destination; drafts in Git. */
const setup = () => {
  const f = fixture()
  f.data.version = 2
  f.data.profiles.dev.authoring = { source: "authored" }
  f.save()
  const drafts = path.join(f.root, "drafts")
  git(drafts, "init", "-q")
  git(drafts, "add", ".")
  git(drafts, "commit", "-q", "-m", "fixture draft")
  return { ...f, drafts }
}

describe("shared draft review queue (E21)", () => {
  test("an agent-created draft is ungranted and appears grouped by source/authoring profile; nothing is written", () => {
    const f = setup()
    // An agent following the advisory destination writes a new skill into the draft root.
    f.skill("drafts/new-helper", "new-helper")
    f.skill("drafts/alpha-variant", "alpha") // same native name as an approved skill
    fs.mkdirSync(path.join(f.drafts, "broken"))
    fs.writeFileSync(path.join(f.drafts, "broken", "SKILL.md"), "---\nname: broken\ndescription: [\n---\n")
    const before = tree(f.drafts)
    const r = hprof("drafts", f.file, "--json")
    expect(r.status).toBe(0)
    const queue = JSON.parse(r.stdout)
    expect(queue.groups.map((g: any) => [g.source, g.origin, g.authoringFor])).toEqual([["authored", "authored", ["dev"]]])
    const byName = Object.fromEntries(queue.groups[0].drafts.map((d: any) => [d.relative, d]))
    expect(byName["draft"]).toMatchObject({ name: "draft", git: "committed", granted: false, valid: true })
    expect(byName["new-helper"]).toMatchObject({ name: "new-helper", git: "untracked", granted: false })
    expect(byName["alpha-variant"].approvedSameName).toEqual([path.join(f.root, "authored", "alpha")])
    expect(byName["broken"]).toMatchObject({ valid: false, problem: "SKILL_FRONTMATTER" })
    expect(queue.total).toBe(4)
    expect(queue.authoring[0].advisory).toMatch(/advisory guidance, not filesystem enforcement/)
    // Not granted: the profile's plan still selects only its declared grants.
    const plan = JSON.parse(hprof("plan", f.file, "dev", "--json").stdout)
    expect(plan.selected.map((s: any) => s.id)).toEqual(["alpha", "gamma"])
    expect(tree(f.drafts)).toEqual(before)
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
    // Exported ordinary-session instructions carry the advisory destination, labelled as such.
    expect(hprof("instructions", f.file).stdout).toMatch(/Authoring \(advisory\): New skills for profile dev: create them as .*drafts/)
  })

  test("the queue never writes the draft root's Git metadata (index refresh after an mtime-only change)", () => {
    const f = setup()
    const index = path.join(f.drafts, ".git", "index")
    // Touch a tracked file's mtime only: plain `git status` would refresh the index stat cache.
    const tracked = path.join(f.drafts, "draft", "SKILL.md")
    const later = new Date(Date.now() + 5_000)
    fs.utimesSync(tracked, later, later)
    const before = fs.readFileSync(index)
    const beforeMtime = fs.statSync(index).mtimeMs
    const r = hprof("drafts", f.file, "--json")
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout).groups[0].drafts.find((d: any) => d.relative === "draft").git).toBe("committed")
    expect(fs.readFileSync(index)).toEqual(before)
    expect(fs.statSync(index).mtimeMs).toBe(beforeMtime)
    expect(fs.existsSync(path.join(f.drafts, ".git", "index.lock"))).toBe(false)
  })

  test("the read-only queue never executes a repository fsmonitor hook", () => {
    const f = setup()
    const marker = path.join(f.root, "fsmonitor-called")
    const hook = path.join(f.root, "fsmonitor.mjs")
    fs.writeFileSync(hook, `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(marker)}, "called"); process.stdout.write("fixture-token\\0");\n`)
    const quote = (file: string) => JSON.stringify(file.replaceAll("\\", "/"))
    expect(git(f.drafts, "config", "core.fsmonitor", `${quote(process.execPath)} ${quote(hook)}`).exitCode).toBe(0)
    // Positive control: this really is an executable hook, not an inert config fixture.
    expect(git(f.drafts, "status", "--porcelain").exitCode).toBe(0)
    expect(fs.existsSync(marker)).toBe(true)
    fs.unlinkSync(marker)
    const index = fs.readFileSync(path.join(f.drafts, ".git", "index"))
    const r = hprof("drafts", f.file, "--json")
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout).groups[0].drafts[0].git).toBe("committed")
    expect(fs.existsSync(marker)).toBe(false)
    expect(fs.readFileSync(path.join(f.drafts, ".git", "index"))).toEqual(index)
  })

  test("authoring must name a declared source with a draftRoot; v1 manifests cannot use it", () => {
    const f = setup()
    f.data.profiles.dev.authoring = { source: "managed" }
    f.save()
    expect(hprof("plan", f.file, "dev").stderr).toMatch(/authoring source has no draftRoot/)
    f.data.version = 1
    f.data.profiles.dev.authoring = { source: "authored" }
    f.save()
    expect(hprof("plan", f.file, "dev").stderr).toMatch(/requires manifest version 2/)
  })
})

describe("effective-source and count report (E23)", () => {
  test("counts distinguish selected, expected-listed and loadable-by-name; observed stays unknown; candidates shown", () => {
    const f = setup()
    // Hidden from model listing but loadable by /skill:name (Pi disable-model-invocation).
    fs.writeFileSync(path.join(f.root, "managed", "gamma", "SKILL.md"), "---\nname: gamma\ndescription: Hidden helper.\ndisable-model-invocation: true\n---\n# gamma\n")
    // A same-name candidate in another approved source, resolved by an explicit binding.
    f.skill("manual/alpha-copy", "alpha")
    f.data.bindings.alpha = { source: "authored", path: "alpha" }
    f.save()
    const r = JSON.parse(hprof("report", f.file, "dev", "--json").stdout)
    expect(r.counts).toEqual({ selected: 2, expectedListed: 1, byNameLoadable: 2, observed: "unknown (not observed: this command starts no native process)" })
    const alpha = r.skills.find((s: any) => s.id === "alpha")
    expect(alpha.bindingOrigin).toBe("explicit binding authored/alpha")
    expect(alpha.candidates.map((c: any) => [c.source, c.selected]).sort()).toEqual([["authored", true], ["manual", false]])
    expect(r.skills.find((s: any) => s.id === "gamma").visibility).toBe("by-name-only")
    expect(r.nativeShadowing).toMatch(/cannot shadow or add/)
    expect(JSON.stringify(r)).not.toMatch(/token/i)
    expect(fs.existsSync(f.data.stateRoot)).toBe(false)
  })

  test("SKILL.md changes are observed against the applied owned generation; grants survive updates; removed grants fail before launch", () => {
    const f = setup()
    f.data.version = 1
    delete f.data.profiles.dev.authoring
    f.save()
    expect(JSON.parse(hprof("report", f.file, "dev", "--json").stdout).skills.every((s: any) => s.change === "no-applied-generation")).toBe(true)
    expect(hprof("apply", f.file, "dev").status).toBe(0)
    const applied = JSON.parse(hprof("report", f.file, "dev", "--json").stdout)
    expect(applied.skills.map((s: any) => s.change)).toEqual(["unchanged-since-applied", "unchanged-since-applied"])
    // Legitimate source update: same id/path, new bytes. The grant survives; the change is visible.
    const alpha = path.join(f.root, "authored", "alpha", "SKILL.md")
    const supporting = path.join(f.root, "authored", "alpha", "scripts.sh")
    fs.writeFileSync(supporting, "#!/bin/sh\necho 'API_KEY=example-not-secret'\n")
    fs.writeFileSync(alpha, fs.readFileSync(alpha, "utf8") + "\nUpdated by the source owner.\n")
    const changed = JSON.parse(hprof("report", f.file, "dev", "--json").stdout)
    expect(changed.skills.find((s: any) => s.id === "alpha").change).toBe("skill-md-changed-since-applied")
    expect(changed.skills.find((s: any) => s.id === "gamma").change).toBe("unchanged-since-applied")
    expect(changed.changeScope).toMatch(/supporting files, upstream history and installer versions are not tracked/)
    // Supporting files stay whole and untouched (no sanitizing).
    expect(fs.readFileSync(supporting, "utf8")).toContain("API_KEY=example-not-secret")
    // Removed/renamed grant: refused at resolution, before any launch or write.
    fs.renameSync(path.join(f.root, "managed", "gamma"), path.join(f.root, "managed", "gamma-renamed"))
    fs.writeFileSync(path.join(f.root, "managed", "gamma-renamed", "SKILL.md"), "---\nname: gamma-renamed\ndescription: Renamed.\n---\n")
    const before = tree(f.data.stateRoot)
    const run = hprof("run", f.file, "dev", "pi", "strict", "--")
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("error[SKILL_MISSING]")
    expect(tree(f.data.stateRoot)).toEqual(before)
  })
})
