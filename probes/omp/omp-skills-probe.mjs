#!/usr/bin/env node
// OMP 19.4.1 native skill-filter probe. Disposable HOME / project /
// canonical sources; `--offline`; no prompt is ever sent (startup `available_commands_update` only),
// so no model request and no credentials. Never touches the real ~/.omp, never uses --alias or
// --profile, never links/copies OMP SQLite databases.
//   node probes/omp/omp-skills-probe.mjs <omp executable>
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"

const OMP = process.argv[2]
if (!OMP) throw new Error("usage: omp-skills-probe.mjs <omp executable>")
const root = realpathSync(mkdtempSync(join(tmpdir(), "hprof-omp-")))
const P = (...s) => join(root, ...s)
const W = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s) }
const skill = (name, body, extra = "") => `---\nname: ${name}\ndescription: ${body} skill ${name}\n${extra}---\n# ${name}\n${body}\n`

function fixtures() {
  // Ordinary native context (stands in for the user's ~/.omp and friends). A fake provider on a
  // closed port with an env-named fake key lets startup reach available_commands_update.
  W(P("home/.omp/agent/models.yml"), "providers:\n  fakeprov:\n    baseUrl: http://127.0.0.1:9/v1\n    api: openai-completions\n    apiKey: HPROF_FAKE_KEY\n    models:\n      - id: fake-model\n        name: Fake\n")
  // Ordinary native context (stands in for the user's ~/.omp and friends).
  W(P("home/.omp/agent/skills/alpha/SKILL.md"), skill("alpha", "NATIVE_ALPHA"))
  W(P("home/.omp/agent/skills/beta/SKILL.md"), skill("beta", "NATIVE_BETA"))
  W(P("home/.omp/agent/skills/hidden-dmi/SKILL.md"), skill("hidden-dmi", "HIDDEN_DMI", "disable-model-invocation: true\n"))
  W(P("home/.omp/agent/skills/hidden-hide/SKILL.md"), skill("hidden-hide", "HIDDEN_HIDE", "hide: true\n"))
  W(P("home/.agents/skills/gamma/SKILL.md"), skill("gamma", "AGENTS_GAMMA"))
  W(P("home/.claude/skills/dup/SKILL.md"), skill("dup", "CLAUDE_DUP"))
  W(P("home/.omp/agent/commands/skill:fake.md"), "---\ndescription: not a skill\n---\nfake command\n")
  W(P("proj/.git/HEAD"), "ref: refs/heads/main\n")
  W(P("proj/.omp/skills/delta/SKILL.md"), skill("delta", "PROJECT_DELTA"))
  // hprof canonical sources (private/manual: NOT visible to ordinary sessions).
  W(P("canonical/dup/SKILL.md"), skill("dup", "CANONICAL_DUP"))
  W(P("canonical/private-one/SKILL.md"), skill("private-one", "CANONICAL_PRIVATE"))
  W(P("canonical/ungranted/SKILL.md"), skill("ungranted", "CANONICAL_UNGRANTED"))
  W(P("canonical/alpha/SKILL.md"), skill("alpha", "CANONICAL_ALPHA"))
  // A generation-like dir: links for the GRANTED skills only.
  mkdirSync(P("gen/skills"), { recursive: true })
  for (const id of ["dup", "private-one", "alpha"]) symlinkSync(P("canonical", id), P("gen/skills", id))
  W(P("gen/overlay.yml"), `skills:\n  customDirectories:\n    - ${P("gen/skills")}\n`)
  W(P("gen/overlay-granted.yml"), `skills:\n  customDirectories:\n    - ${P("gen/skills")}\n  includeSkills:\n    - dup\n    - private-one\n    - alpha\n`)
  W(P("gen/overlay-clear-ignored.yml"), `skills:\n  customDirectories:\n    - ${P("gen/skills")}\n  ignoredSkills: []\n`)
}

const listing = (dir) => existsSync(dir) ? (readdirSync(dir, { recursive: true })).sort().map((f) => relative(root, join(dir, f))) : []
const env = (extra = {}) => ({ PATH: process.env.PATH, HOME: P("home"), TMPDIR: process.env.TMPDIR, HPROF_FAKE_KEY: "fake-key-not-real", ...extra })

function startup(name, args, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(OMP, ["--mode", "rpc", "--no-session", "--no-ui", "--offline", ...args], { cwd: P("proj"), env: env(extraEnv), stdio: ["pipe", "pipe", "pipe"] })
    let buf = "", err = "", update = null
    child.stdout.on("data", (d) => {
      buf += d
      let i
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        try { const r = JSON.parse(line); if (r.type === "available_commands_update" && !update) { update = r; child.stdin.end() } } catch {}
      }
    })
    child.stderr.on("data", (d) => (err += d))
    const kill = setTimeout(() => child.kill("SIGKILL"), 60000)
    child.on("close", (code) => {
      clearTimeout(kill)
      const commands = update?.commands ?? []
      const skills = commands.filter((c) => c.source === "skill").map((c) => c.name).sort()
      const skillPrefixedNonSkill = commands.filter((c) => c.source !== "skill" && c.name.startsWith("skill:")).map((c) => `${c.source}:${c.name}`)
      resolve({ name, args: args.map((a) => a.replaceAll(root, "<tmp>")), exit: code, sawUpdate: update !== null, skillCommands: skills, skillCount: skills.length, skillPrefixedNonSkill, stderrTail: err.split("\n").filter(Boolean).slice(-2).map((l) => l.replaceAll(root, "<tmp>").slice(0, 200)) })
    })
  })
}

function skillList(name, extraEnv = {}) {
  const r = spawnSync(OMP, ["skill", "list", P("proj"), "--json"], { env: env(extraEnv), encoding: "utf-8", timeout: 60000 })
  let parsed = null
  try { parsed = JSON.parse(r.stdout) } catch {}
  return {
    name, exit: r.status,
    skills: (parsed?.skills ?? []).map((s) => ({ name: s.name, source: s.source, hide: s.hide, baseDir: s.baseDir.replaceAll(root, "<tmp>") })).sort((a, b) => a.name.localeCompare(b.name)),
    warnings: (parsed?.warnings ?? []).map((w) => w.message.replaceAll(root, "<tmp>")),
    stderrTail: r.stderr.split("\n").filter(Boolean).slice(-2).map((l) => l.replaceAll(root, "<tmp>").slice(0, 200))
  }
}

try {
  fixtures()
  const version = spawnSync(OMP, ["--version"], { env: env(), encoding: "utf-8" }).stdout.trim()
  const homeBefore = listing(P("home"))
  const results = { version, platform: `${process.platform}-${process.arch}` }

  // Does the read-only listing write into the native context?
  results.list_plain = skillList("skill list (ordinary context)")
  results.list_writes = listing(P("home")).filter((f) => !homeBefore.includes(f))
  results.list_overlay_granted = skillList("skill list with PI_CONFIG_FILES overlay + includeSkills", {
    PI_CONFIG_FILES: P("gen/overlay-granted.yml")
  })

  results.startup = []
  results.startup.push(await startup("none", []))
  results.startup.push(await startup("--skills=alpha,beta", ["--skills=alpha,beta"]))
  results.startup.push(await startup("--skills=zz-missing", ["--skills=zz-missing"]))
  results.startup.push(await startup("--no-skills", ["--no-skills"]))
  results.startup.push(await startup("--no-skills --skills=alpha", ["--no-skills", "--skills=alpha"]))
  results.startup.push(await startup("--skills=hidden-dmi,hidden-hide", ["--skills=hidden-dmi,hidden-hide"]))
  results.startup.push(await startup("--config overlay (custom dir) + --skills=dup,private-one,alpha", ["--config", P("gen/overlay.yml"), "--skills=dup,private-one,alpha"]))
  results.startup.push(await startup("--config overlay + --skills=ungranted", ["--config", P("gen/overlay.yml"), "--skills=ungranted"]))
  results.startupWrites = listing(P("home")).filter((f) => !homeBefore.includes(f))

  // User settings interactions: ignoredSkills / includeSkills / customDirectories.
  W(P("home/.omp/agent/config.yml"), `skills:\n  ignoredSkills:\n    - alpha\n  includeSkills:\n    - beta\n  customDirectories:\n    - ${P("canonical")}\n`)
  results.settings = []
  results.settings.push(await startup("user config ignored=[alpha] include=[beta] custom=[canonical]; no flags", []))
  results.settings.push(await startup("same + --skills=alpha,gamma", ["--skills=alpha,gamma"]))
  results.settings.push(await startup("same + --config overlay + --skills=alpha,dup,private-one", ["--config", P("gen/overlay.yml"), "--skills=alpha,dup,private-one"]))
  results.settings.push(await startup("same + --config overlay(ignoredSkills: []) + --skills=alpha,dup,private-one", ["--config", P("gen/overlay-clear-ignored.yml"), "--skills=alpha,dup,private-one"]))
  results.list_with_user_settings_and_overlay = skillList("skill list: user config + granted overlay", { PI_CONFIG_FILES: P("gen/overlay-granted.yml") })
  rmSync(P("home/.omp/agent/config.yml"))

  results.dbFilesInHome = listing(P("home")).filter((f) => /\.db$/.test(f))
  process.stdout.write(JSON.stringify(results, null, 2) + "\n")
} finally {
  if (!process.env.HPROF_KEEP) rmSync(root, { recursive: true, force: true }); else console.error("kept", root)
}
