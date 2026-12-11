// Draft-queue Git state correctness (`hprof drafts --json`, public CLI seam): the queue reports
// the draft repository's ordinary state, keeps Git's built-in conversions (mtime-only and CRLF
// touches stay "committed"), and reports "unknown" rather than running an external clean/process
// filter helper or inspecting a submodule. Variables a surrounding Git process exports do not
// redirect the query. Disposable repositories and HOME only.
import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { queueGitEnv } from "../../../src/reporting/drafts.ts"
import { fixture } from "../domain/fixture.ts"

const main = path.resolve(import.meta.dir, "../../../src/main.ts")
const homes: Array<string> = []
afterEach(() => { for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true }) })

/** Ordinary environment for one fixture: its own HOME, no system config, no inherited GIT_*. */
const baseEnv = (home: string): Record<string, string> => {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("GIT_")) env[k] = v
  return { ...env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), GIT_CONFIG_NOSYSTEM: "1" }
}
const git = (cwd: string, env: Record<string, string>, ...args: Array<string>) => {
  const r = Bun.spawnSync(["git", "-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture", "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`)
  return r
}
const skill = (dir: string, name: string, body = "") => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture ${name}.\n---\n${body}`)
}
let later = 5_000
const touchLater = (file: string) => { later += 5_000; const t = new Date(Date.now() + later); fs.utimesSync(file, t, t) }
const quote = (file: string) => JSON.stringify(file.replaceAll("\\", "/"))

/** v2 manifest whose authored draftRoot is a Git repository with committed drafts `a` and `b`. */
const setup = () => {
  const f = fixture()
  f.data.version = 2
  f.save()
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-drafts-home-")))
  homes.push(home)
  const env = baseEnv(home)
  const drafts = path.join(f.root, "drafts")
  fs.rmSync(drafts, { recursive: true, force: true })
  skill(path.join(drafts, "a"), "a", "line\n")
  skill(path.join(drafts, "b"), "b", "line\n")
  git(drafts, env, "init", "-q")
  git(drafts, env, "add", "-A")
  git(drafts, env, "commit", "-qm", "fixture")
  const marker = path.join(f.root, "HELPER-RAN")
  // Portable clean filter (Bun/Node script run by the test runtime): records that it ran, passes content through.
  const script = path.join(f.root, "clean-filter.mjs")
  fs.writeFileSync(script, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(marker)}, "ran\\n"); process.stdin.pipe(process.stdout);\n`)
  const helper = `${quote(process.execPath)} ${quote(script)}`
  const states = (extraEnv: Record<string, string> = {}) => {
    const r = Bun.spawnSync([process.execPath, main, "drafts", f.file, "--json"], { cwd: os.tmpdir(), env: { ...env, ...extraEnv }, stdout: "pipe", stderr: "pipe" })
    expect(r.exitCode, r.stderr.toString()).toBe(0)
    return Object.fromEntries(JSON.parse(r.stdout.toString()).groups[0].drafts.map((d: any) => [d.relative, d.git]))
  }
  return { ...f, drafts, env, home, marker, helper, states, helperRan: () => fs.existsSync(marker) }
}

describe("draft queue Git state", () => {
  test("ordinary states: committed, modified, untracked; mtime-only and CRLF-normalized touches stay committed", () => {
    const f = setup()
    // `b` is normalized to CRLF in the working tree by a built-in attribute (no external helper).
    fs.writeFileSync(path.join(f.drafts, ".gitattributes"), "b/** text eol=crlf\n")
    git(f.drafts, f.env, "add", ".gitattributes")
    git(f.drafts, f.env, "commit", "-qm", "attrs")
    fs.rmSync(path.join(f.drafts, "b/SKILL.md"))
    git(f.drafts, f.env, "checkout", "--", "b/SKILL.md")
    expect(fs.readFileSync(path.join(f.drafts, "b/SKILL.md"), "utf8")).toContain("\r\n")
    touchLater(path.join(f.drafts, "a/SKILL.md"))
    touchLater(path.join(f.drafts, "b/SKILL.md"))
    skill(path.join(f.drafts, "c"), "c")
    expect(f.states()).toEqual({ a: "committed", b: "committed", c: "untracked" })
    fs.appendFileSync(path.join(f.drafts, "a/SKILL.md"), "edit\n")
    expect(f.states()).toEqual({ a: "modified", b: "committed", c: "untracked" })
  })

  test("a configured clean filter (repo .gitattributes or .git/info/attributes) reports unknown and never runs", () => {
    for (const where of ["worktree", "info"] as const) {
      const f = setup()
      const line = "a/** filter=custom\n"
      if (where === "worktree") fs.writeFileSync(path.join(f.drafts, ".gitattributes"), line)
      else fs.writeFileSync(path.join(f.drafts, ".git/info/attributes"), line)
      git(f.drafts, f.env, "config", "filter.custom.clean", f.helper)
      touchLater(path.join(f.drafts, "a/SKILL.md"))
      // Positive control: ordinary `git status` really runs this helper on the stat-dirty file.
      git(f.drafts, f.env, "status", "--porcelain")
      expect(f.helperRan()).toBe(true)
      fs.rmSync(f.marker)
      touchLater(path.join(f.drafts, "a/SKILL.md")) // stat-dirty again after that status refreshed the index
      const states = f.states()
      expect(states.a).toBe("unknown")
      expect(states.b).toBe("committed")
      expect(f.helperRan()).toBe(false)
    }
  })

  test("a filter attribute without a configured driver keeps the ordinary state", () => {
    const f = setup()
    fs.writeFileSync(path.join(f.drafts, ".git/info/attributes"), "a/** filter=notconfigured\n")
    touchLater(path.join(f.drafts, "a/SKILL.md"))
    expect(f.states()).toEqual({ a: "committed", b: "committed" })
  })

  test("variables exported by a surrounding Git process do not redirect the query or leave trace files", () => {
    const f = setup()
    fs.appendFileSync(path.join(f.drafts, "a/SKILL.md"), "edit\n")
    const other = path.join(f.root, "other-repo")
    fs.mkdirSync(other)
    git(other, f.env, "init", "-q")
    const trace = path.join(f.root, "TRACE")
    const states = f.states({ GIT_DIR: path.join(other, ".git"), GIT_WORK_TREE: other, GIT_TRACE: trace, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "status.showUntrackedFiles", GIT_CONFIG_VALUE_0: "no" })
    expect(states).toEqual({ a: "modified", b: "committed" })
    expect(fs.existsSync(trace)).toBe(false)
  })

  test("a draft containing a submodule (gitlink) reports unknown instead of inspecting it", () => {
    const f = setup()
    const sub = path.join(f.root, "sub-origin")
    fs.mkdirSync(sub)
    git(sub, f.env, "init", "-q")
    fs.writeFileSync(path.join(sub, "f"), "x\n")
    git(sub, f.env, "add", "-A")
    git(sub, f.env, "commit", "-qm", "sub")
    git(f.drafts, f.env, "submodule", "-q", "add", sub, "a/vendor")
    git(f.drafts, f.env, "commit", "-qm", "submodule")
    expect(f.states()).toEqual({ a: "unknown", b: "committed" })
  })
})

describe("draft queue Git environment", () => {
  test("GIT_* names are matched case-insensitively (Windows environment names are case-insensitive)", () => {
    const env = queueGitEnv({ PATH: "/bin", Git_Dir: "/elsewhere/.git", git_trace: "/tmp/t", GIT_CONFIG_PARAMETERS: "x", Git_Ceiling_Directories: "/home", git_config_global: "/home/.gitconfig", GIT_OPTIONAL_LOCKS: "1" })
    expect(env).toEqual({ PATH: "/bin", Git_Ceiling_Directories: "/home", git_config_global: "/home/.gitconfig", GIT_OPTIONAL_LOCKS: "0" })
  })
})
