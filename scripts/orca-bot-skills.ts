#!/usr/bin/env bun
// Sync hprof profiles into Orca bots named after them.
//
// An Orca bot keeps its abilities as real folders in ~/.orca/bots/<name>/skills/ and Orca links them
// for the agent the bot runs on; it ignores symlinked skill folders. So each profile's selected
// skills are copied there. Re-run to re-sync after a skill or profile changes.
//
// Only folders recorded in skills/.hprof-managed.json are replaced or removed; a skill folder the
// bot already had is never overwritten. Bots are created through Orca: `--propose` runs
// `orca bot create --offer` (from an Orca bot's chat) for every profile without a bot, and nothing
// exists until the owner presses Create bot. scripts/orca_bot_skills.py is the Python equivalent.
//
//   bun scripts/orca-bot-skills.ts (--all | --profile <name>...) [--propose [--agent claude]] [--dry-run]
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, relative, resolve, sep } from "node:path"
import { parseArgs } from "node:util"

const MARKER = ".hprof-managed.json"
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

type Managed = { profile: string; skills: Record<string, string> }
type Selected = { name: string; path: string; fingerprint: string }

function die(message: string): never {
  console.error(`orca-bot-skills: ${message}`)
  process.exit(1)
}

const { values } = parseArgs({
  options: {
    profile: { type: "string", multiple: true, default: [] },
    all: { type: "boolean", default: false },
    propose: { type: "boolean", default: false },
    agent: { type: "string", default: "claude" },
    "bots-dir": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
})
if (values.help || (!values.all && values.profile.length === 0)) {
  console.log("usage: bun scripts/orca-bot-skills.ts (--all | --profile <name>...) [--propose [--agent <id>]] [--dry-run] [--bots-dir <dir>]")
  process.exit(values.help ? 0 : 2)
}
const dryRun = values["dry-run"]
const hprofBin = process.env.HPROF_BIN ?? "hprof"
const orcaBin = process.env.ORCA_CLI_COMMAND ?? "orca"
const botsDir = resolve(values["bots-dir"] ?? join(homedir(), ".orca", "bots"))

const registrationFile = resolve(
  process.env.HPROF_CONFIG ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "hprof", "default.json"),
)
if (!existsSync(registrationFile)) die(`no registered hprof configuration at ${registrationFile}; run hprof register first`)
const manifestPath: string = JSON.parse(readFileSync(registrationFile, "utf8")).manifest
const manifestProfiles: Record<string, { purpose?: string }> = JSON.parse(readFileSync(manifestPath, "utf8")).profiles ?? {}
const profiles = values.all ? Object.keys(manifestProfiles) : values.profile
for (const p of profiles) if (!(p in manifestProfiles)) die(`profile ${JSON.stringify(p)} is not in ${manifestPath}`)

/** Orca's folder name for a bot's display name (shared/bots/bot-folder-name.js, Orca 1.4.299). */
function botFolderName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/(\p{M}+)|[^a-z0-9]+/gu, (_run, marks) => (marks ? "" : "-"))
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "")
  if (!slug) return "bot"
  return /^(con|prn|aux|nul|com\d|lpt\d)$/.test(slug) ? `${slug}-bot` : slug
}

function run(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8" })
  if (r.error) die(`${cmd} could not run: ${r.error.message}`)
  if (r.status !== 0) die(`${cmd} ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`)
  return r.stdout
}

function selectedSkills(profile: string): Selected[] {
  const out = JSON.parse(run(hprofBin, ["resolve", manifestPath, profile, "--json"]))
  return (out.selected as Selected[]).map(({ name, path, fingerprint }) => {
    if (!SKILL_NAME.test(name)) die(`skill name ${JSON.stringify(name)} in ${profile} is not a safe folder name`)
    return { name, path, fingerprint }
  })
}

let failed = false
for (const profile of profiles) {
  const home = join(botsDir, botFolderName(profile))
  if (!existsSync(home)) {
    if (!values.propose) {
      console.log(`${profile}: no bot at ${home}; create one named "${profile}" in Orca (or re-run with --propose from a bot chat)`)
      continue
    }
    const purpose = manifestProfiles[profile]?.purpose ?? `Work as the ${profile} harness profile`
    const args = ["bot", "create", "--offer", "--name", profile, "--purpose", purpose, "--agent", values.agent, "--json"]
    if (dryRun) console.log(`${profile}: would propose: ${orcaBin} ${args.join(" ")}`)
    else {
      run(orcaBin, args)
      console.log(`${profile}: proposed a bot; press Create bot in the chat, then re-run to copy its skills`)
    }
    continue
  }

  const skillsDir = join(home, "skills")
  const markerFile = join(skillsDir, MARKER)
  const managed: Managed = existsSync(markerFile)
    ? JSON.parse(readFileSync(markerFile, "utf8"))
    : { profile, skills: {} }
  const wanted = selectedSkills(profile)
  const next: Managed = { profile, skills: {} }
  const changes: string[] = []

  for (const skill of wanted) {
    const dest = join(skillsDir, skill.name)
    const owned = skill.name in managed.skills
    if (existsSync(dest) && !owned) {
      console.warn(`${profile}: kept the bot's own ${skill.name}; not replaced`)
      failed = true
      continue
    }
    next.skills[skill.name] = skill.fingerprint
    if (owned && managed.skills[skill.name] === skill.fingerprint && existsSync(dest)) continue
    changes.push(`${existsSync(dest) ? "update" : "add"} ${skill.name}`)
    if (dryRun) continue
    mkdirSync(skillsDir, { recursive: true })
    // Orca's scanner skips dot folders, so a half-written copy is never loaded.
    const staging = join(skillsDir, `.hprof-staging-${skill.name}`)
    rmSync(staging, { recursive: true, force: true })
    cpSync(skill.path, staging, {
      recursive: true,
      dereference: true,
      filter: (src) => !relative(skill.path, src).split(sep).includes(".git"),
    })
    rmSync(dest, { recursive: true, force: true })
    renameSync(staging, dest)
  }
  for (const name of Object.keys(managed.skills)) {
    if (name in next.skills) continue
    changes.push(`remove ${name}`)
    if (!dryRun) rmSync(join(skillsDir, name), { recursive: true, force: true })
  }

  const markerText = `${JSON.stringify(next, null, 2)}\n`
  const markerChanged = !existsSync(markerFile) || readFileSync(markerFile, "utf8") !== markerText
  if (changes.length === 0 && !markerChanged) {
    console.log(`${profile}: unchanged (${wanted.length} skills)`)
    continue
  }
  if (!dryRun) writeFileSync(markerFile, markerText)
  console.log(`${profile}: ${dryRun ? "would " : ""}${changes.length ? changes.join(", ") : "record managed skills"}`)
}
process.exit(failed ? 1 : 0)
