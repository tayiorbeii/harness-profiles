// scripts/orca-bot-skills.ts and scripts/orca_bot_skills.py against a synthetic Orca bots folder,
// with stub `hprof resolve` and `orca bot create` executables. The stubs are compiled once into real
// executables (hprof.exe/orca.exe on Windows) so the scripts spawn them without a shell, as they do
// an installed hprof.exe, on every platform.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = path.resolve(import.meta.dir, "../../..")
const tsScript = path.join(root, "scripts/orca-bot-skills.ts")
const pyScript = path.join(root, "scripts/orca_bot_skills.py")
const python = Bun.which("python3")

const exe = process.platform === "win32" ? ".exe" : ""
let stubs = ""
beforeAll(() => {
  stubs = fs.mkdtempSync(path.join(os.tmpdir(), "hprof-orca-stubs-"))
  const sources = {
    hprof: `const [, , cmd, , profile] = process.argv\nif (cmd !== "resolve") process.exit(9)\nconsole.log(JSON.stringify(JSON.parse(require("node:fs").readFileSync(process.env.STUB_RESOLVE_FILE, "utf8"))[profile]))\n`,
    orca: `require("node:fs").appendFileSync(process.env.STUB_ORCA_LOG, JSON.stringify(process.argv.slice(2)) + "\\n")\nconsole.log("{}")\n`,
  }
  for (const [name, source] of Object.entries(sources)) {
    const src = path.join(stubs, `${name}.ts`)
    fs.writeFileSync(src, source)
    const build = Bun.spawnSync([process.execPath, "build", "--compile", src, "--outfile", path.join(stubs, name + exe)], { stdout: "pipe", stderr: "pipe" })
    if (build.exitCode !== 0) throw new Error(build.stderr.toString())
  }
}, 120_000)
afterAll(() => fs.rmSync(stubs, { recursive: true, force: true }))

let dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
  dirs = []
})

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

const fixture = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hprof-orca-bots-"))
  dirs.push(dir)
  const manifest = path.join(dir, "profiles.json")
  write(manifest, JSON.stringify({ version: 2, profiles: { "ui-expert": { purpose: "Review UIs" }, default: { purpose: "Everyday work" } } }))
  const registration = path.join(dir, "default.json")
  write(registration, JSON.stringify({ version: 1, manifest }))

  // Canonical skills: nested files, a symlinked file (must be copied as a real file) and a .git folder (skipped).
  const skills = path.join(dir, "canonical")
  write(path.join(skills, "design/SKILL.md"), "---\nname: design\n---\nDesign v1\n")
  write(path.join(skills, "design/references/notes.md"), "notes\n")
  write(path.join(skills, "design/.git/HEAD"), "ref: main\n")
  write(path.join(skills, "shared.md"), "shared text\n")
  fs.symlinkSync(path.join(skills, "shared.md"), path.join(skills, "design/shared.md"))
  write(path.join(skills, "review/SKILL.md"), "---\nname: review\n---\nReview\n")

  const resolveFile = path.join(dir, "resolve.json")
  const setResolve = (selected: Record<string, { name: string; fp: string }[]>) =>
    write(resolveFile, JSON.stringify(Object.fromEntries(Object.entries(selected).map(([p, list]) => [
      p, { profile: p, selected: list.map(({ name, fp }) => ({ id: name, name, path: path.join(skills, name), fingerprint: fp })) },
    ]))))
  setResolve({ "ui-expert": [{ name: "design", fp: "d1" }, { name: "review", fp: "r1" }], default: [{ name: "review", fp: "r1" }] })

  const orcaLog = path.join(dir, "orca.log")

  const bots = path.join(dir, "bots")
  fs.mkdirSync(path.join(bots, "ui-expert"), { recursive: true })
  const env = { ...process.env, HPROF_CONFIG: registration, HPROF_BIN: path.join(stubs, `hprof${exe}`), ORCA_CLI_COMMAND: path.join(stubs, `orca${exe}`),
    STUB_RESOLVE_FILE: resolveFile, STUB_ORCA_LOG: orcaLog }
  return { dir, bots, orcaLog, setResolve, env }
}

const run = (cmd: string[], env: Record<string, string | undefined>) => {
  const p = Bun.spawnSync(cmd, { env, stdout: "pipe", stderr: "pipe" })
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() }
}

/** Every path under a folder with its kind and contents, for exact comparison. Paths use "/" on every platform. */
const snapshot = (dir: string): string[] => {
  const out: string[] = []
  const walk = (rel: string) => {
    const abs = path.join(dir, rel)
    for (const name of fs.readdirSync(abs).sort()) {
      const r = rel === "" ? name : `${rel}/${name}`
      const full = path.join(dir, ...r.split("/"))
      const st = fs.lstatSync(full)
      if (st.isSymbolicLink()) out.push(`link ${r}`)
      else if (st.isDirectory()) { out.push(`dir ${r}`); walk(r) }
      else out.push(`file ${r} ${fs.readFileSync(full, "utf8")}`)
    }
  }
  if (fs.existsSync(dir)) walk("")
  return out
}

const tool = (lang: "ts" | "py") => (lang === "ts" ? ["bun", tsScript] : [python!, pyScript])

for (const lang of ["ts", "py"] as const) {
  describe.skipIf(lang === "py" && !python)(`orca bot skills (${lang})`, () => {
    test("copies real skill folders into existing bots, reports missing bots, and is idempotent", () => {
      const f = fixture()
      const first = run([...tool(lang), "--all", "--bots-dir", f.bots], f.env)
      expect(first.err).toBe("")
      expect(first.code).toBe(0)
      expect(first.out).toContain("ui-expert: add design, add review")
      expect(first.out).toContain(`default: no bot at ${path.join(f.bots, "default")}`)
      const skills = path.join(f.bots, "ui-expert/skills")
      expect(snapshot(skills)).toEqual([
        "file .hprof-managed.json " + JSON.stringify({ profile: "ui-expert", skills: { design: "d1", review: "r1" } }, null, 2) + "\n",
        "dir design",
        "file design/SKILL.md ---\nname: design\n---\nDesign v1\n",
        "dir design/references",
        "file design/references/notes.md notes\n",
        "file design/shared.md shared text\n",
        "dir review",
        "file review/SKILL.md ---\nname: review\n---\nReview\n",
      ])
      expect(fs.existsSync(f.orcaLog)).toBe(false)
      expect(run([...tool(lang), "--profile", "ui-expert", "--bots-dir", f.bots], f.env).out).toBe("ui-expert: unchanged (2 skills)\n")
    })

    test("re-sync updates changed skills, removes dropped ones and never replaces the bot's own", () => {
      const f = fixture()
      run([...tool(lang), "--profile", "ui-expert", "--bots-dir", f.bots], f.env)
      const skills = path.join(f.bots, "ui-expert/skills")
      write(path.join(skills, "mine/SKILL.md"), "bot's own\n")
      write(path.join(skills, "review-own/SKILL.md"), "x\n")
      fs.writeFileSync(path.join(f.dir, "canonical/design/SKILL.md"), "Design v2\n")
      f.setResolve({ "ui-expert": [{ name: "design", fp: "d2" }], default: [] })
      const r = run([...tool(lang), "--profile", "ui-expert", "--bots-dir", f.bots], f.env)
      expect(r.code).toBe(0)
      expect(r.out).toBe("ui-expert: update design, remove review\n")
      expect(fs.readFileSync(path.join(skills, "design/SKILL.md"), "utf8")).toBe("Design v2\n")
      expect(fs.existsSync(path.join(skills, "review"))).toBe(false)
      expect(fs.readFileSync(path.join(skills, "mine/SKILL.md"), "utf8")).toBe("bot's own\n")

      f.setResolve({ "ui-expert": [{ name: "design", fp: "d2" }, { name: "mine", fp: "m1" }], default: [] })
      const conflict = run([...tool(lang), "--profile", "ui-expert", "--bots-dir", f.bots], f.env)
      expect(conflict.code).toBe(1)
      expect(conflict.err).toContain("kept the bot's own mine")
      expect(fs.readFileSync(path.join(skills, "mine/SKILL.md"), "utf8")).toBe("bot's own\n")
    })

    test("--propose offers a bot for each profile without one; --dry-run changes nothing", () => {
      const f = fixture()
      const dry = run([...tool(lang), "--all", "--propose", "--dry-run", "--bots-dir", f.bots], f.env)
      expect(dry.code).toBe(0)
      expect(dry.out).toContain("default: would propose:")
      expect(fs.existsSync(f.orcaLog)).toBe(false)
      expect(snapshot(path.join(f.bots, "ui-expert"))).toEqual([])

      expect(run([...tool(lang), "--all", "--propose", "--bots-dir", f.bots], f.env).code).toBe(0)
      expect(fs.readFileSync(f.orcaLog, "utf8").trim().split("\n").map((l) => JSON.parse(l))).toEqual([
        ["bot", "create", "--offer", "--name", "default", "--purpose", "Everyday work", "--agent", "claude", "--json"],
      ])
    })

    test("refuses a profile that is not in the registered manifest", () => {
      const f = fixture()
      const r = run([...tool(lang), "--profile", "missing", "--bots-dir", f.bots], f.env)
      expect(r.code).toBe(1)
      expect(snapshot(path.join(f.bots, "ui-expert"))).toEqual([])
    })
  })
}

test.skipIf(!python)("Bun and Python versions produce identical bots", () => {
  const a = fixture()
  const b = fixture()
  const ra = run([...tool("ts"), "--all", "--bots-dir", a.bots], a.env)
  const rb = run([...tool("py"), "--all", "--bots-dir", b.bots], b.env)
  expect(rb.out.replaceAll(b.bots, "<bots>")).toBe(ra.out.replaceAll(a.bots, "<bots>"))
  expect(snapshot(b.bots)).toEqual(snapshot(a.bots))
})
