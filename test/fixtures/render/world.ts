// Synthetic render/diff world: canonical skills, a v2 manifest, a fixture Hermes profile and Orca
// bot, and deterministic snapshots (bytes + listing + link targets) for no-write assertions.
// Secret markers are planted where a careless renderer could echo them.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

export const SECRETS = ["sk-live-SECRETVALUE0123456789", "SECRET-HUB-TOKEN-42", "SECRET_ENV_VALUE", "SECRET-PERSONA-TEXT", "SECRET-MEMORY"]
const repo = path.resolve(import.meta.dir, "../../..")
const main = path.join(repo, "src/main.ts")

export const hprof = (...args: Array<string>) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { cwd: os.tmpdir(), stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}

const write = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}
const skill = (dir: string, name: string, description = `fixture ${name}`) => write(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`)

/** Every entry under `dir` with bytes or link target, so any write, link or new file shows up. */
export const snapshot = (dir: string): Array<[string, string]> =>
  (fs.readdirSync(dir, { recursive: true }) as Array<string>).sort().map((f) => {
    const full = path.join(dir, f)
    const st = fs.lstatSync(full)
    return [f, st.isSymbolicLink() ? `-> ${fs.readlinkSync(full)}` : st.isDirectory() ? "<dir>" : fs.readFileSync(full, "base64")]
  })

export const world = (options: { granted?: Array<string> } = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-render-")))
  const skills = path.join(root, "skills")
  for (const name of ["alpha", "beta", "delta", "epsilon", "unused"]) skill(path.join(skills, name), name)
  const store = path.join(root, "store")
  for (const name of ["s1", "s2"]) skill(path.join(store, name), name)
  fs.mkdirSync(path.join(root, "work"))

  // Hermes profile (HERMES_HOME layout).
  const hermes = path.join(root, "hermes-profile")
  skill(path.join(hermes, "skills", "beta"), "beta", "local copy")
  skill(path.join(hermes, "skills", "local-only"), "local-only")
  skill(path.join(hermes, "skills", ".archive", "old"), "archived-old")
  write(path.join(hermes, "config.yaml"), [
    "model:",
    `  api_key: ${SECRETS[0]}`,
    "skills:",
    "  external_dirs:",
    `    - ${store}`,
    `    - ${path.join(skills, "alpha")}`,
    "    - ${TEAM_SKILLS}",
    "    - /does/not/exist",
    "  disabled: [delta]",
    "  platform_disabled:",
    "    telegram: [epsilon]",
    "  inline_shell: false",
    `  hub_token: ${SECRETS[1]}`,
    ""
  ].join("\n"))
  write(path.join(hermes, ".env"), `OPENAI_API_KEY=${SECRETS[2]}\n`)
  write(path.join(hermes, "SOUL.md"), `${SECRETS[3]}\n`)
  write(path.join(hermes, "memories", "m.md"), `${SECRETS[4]}\n`)

  // Orca bot directory.
  const bot = path.join(root, "orca-bot")
  write(path.join(bot, "SOUL.md"), `${SECRETS[3]}\n`)
  write(path.join(bot, ".env"), `KEY=${SECRETS[2]}\n`)
  skill(path.join(bot, "skills", "beta"), "beta", "bot real folder")
  fs.symlinkSync(path.join(skills, "unused"), path.join(bot, "skills", "linked-in-scanner"))
  const claude = path.join(bot, ".claude", "skills")
  fs.mkdirSync(claude, { recursive: true })
  fs.symlinkSync(path.join(skills, "alpha"), path.join(claude, "alpha"))
  fs.symlinkSync(path.join(store, "s1"), path.join(claude, "beta"))
  skill(path.join(claude, "delta"), "delta", "real folder in link dir")
  fs.symlinkSync(path.join(store, "s2"), path.join(claude, "zeta"))

  const state = path.join(root, "state")
  const granted = options.granted ?? ["alpha", "beta", "delta", "epsilon"]
  const manifest = {
    version: 2,
    stateRoot: state,
    sources: { authored: { root: skills, origin: "authored", owner: "user" } },
    bindings: {},
    base: granted,
    profiles: { dev: { purpose: "Render", cwd: path.join(root, "work"), add: [], exclude: [] } },
    targets: {}
  }
  const file = path.join(root, "profiles.json")
  write(file, JSON.stringify(manifest, null, 2))
  return { root, skills, store, hermes, bot, state, file, manifest, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}
