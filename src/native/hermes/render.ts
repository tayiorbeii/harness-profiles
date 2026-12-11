/**
 * Read-only Hermes desired-config render and semantic diff (Phase 13, E20; A3, A8–A10).
 *
 * Qualified against Hermes Agent 0.17.0 source (git v2026.4.16-8495-g5de8a8fbe, read-only):
 * - A profile is a HERMES_HOME directory (`~/.hermes` = default, `~/.hermes/profiles/<name>`);
 *   `config.yaml` and the local `skills/` live directly in it (hermes_constants.py:663-674,
 *   hermes_cli/profiles.py:244-336).
 * - `skills.external_dirs` is a string or list; each entry expands `~` and `${VAR}`, resolves
 *   relative to HERMES_HOME, must be an existing directory, and an entry equal to the local skills
 *   dir is skipped (agent/skill_utils.py:416-496). A single skill folder works as an entry: the walk
 *   yields its root SKILL.md (agent/skill_utils.py:696-722).
 * - Discovery scans local `skills/` first, then external dirs in order; the first name wins
 *   (tools/skills_tool.py:603-650). `skills.disabled` and `skills.platform_disabled.<platform>` hide
 *   by name (agent/skill_utils.py:353-388). There is no `create_dir` key and no project/cwd skill
 *   scan in this version; `.hub`/`.archive` are excluded (agent/skill_utils.py:27-44).
 * - Curator eligibility is name-based (tools/skill_usage.py:415-440); its effect on external
 *   single-skill mounts is not established, so pinning is advised, not assumed.
 *
 * Hermes always lists its profile-local skills too, so strict grants cannot be honoured. `hermes`
 * itself is never executed: even `--version` writes `.update_check`/logs into HERMES_HOME and runs a
 * git update check (hermes_cli/banner.py:295-360). `.env`, persona and memory files are never read.
 */
import { Effect, FileSystem } from "effect"
import * as os from "node:os"
import * as path from "node:path"
import { parse as parseYaml, parseDocument, stringify as stringifyYaml } from "yaml"
import {
  type GrantedSkill,
  type HostContext,
  independence,
  LIVE_RELOAD_NOTE,
  type RenderError,
  renderError,
  type RenderMode,
  type RuntimeFacts,
  safeKey
} from "./render-common.ts"

export const HERMES_QUALIFIED_VERSION = "0.17.0"
const EXCLUDED_DIRS = new Set([".git", ".github", ".hub", ".archive", ".venv", "venv", "node_modules", "site-packages", "__pycache__", ".tox", ".nox", ".pytest_cache", ".mypy_cache", ".ruff_cache"])
const SUPPORT_DIRS = new Set(["references", "templates", "assets", "scripts"])
const WALK_LIMIT = 5000

// ---------------------------------------------------------------------------------------------
// Facts (read-only inspection)
// ---------------------------------------------------------------------------------------------

export type ExternalDirKind = "single-skill" | "store" | "empty" | "missing" | "env-reference" | "local-skills-dir" | "not-a-string"

export interface ExternalDirFact {
  readonly raw: string
  readonly resolved: string | null
  readonly kind: ExternalDirKind
  /** Skill names found (single-skill: one; store: all found, bounded). */
  readonly names: ReadonlyArray<string>
}

export interface HermesTargetFacts {
  readonly target: string
  readonly configPresent: boolean
  readonly externalDirs: ReadonlyArray<ExternalDirFact>
  readonly disabled: ReadonlyArray<string>
  readonly platformDisabled: Readonly<Record<string, ReadonlyArray<string>>>
  /** Other `skills.*` keys: booleans/numbers shown, anything else omitted. */
  readonly otherSkillKeys: ReadonlyArray<{ readonly key: string; readonly value: boolean | number | "<omitted>" }>
  /** Top-level config keys besides `skills`: names only, values never read into the output. */
  readonly otherTopLevelKeys: ReadonlyArray<string>
  readonly localSkills: ReadonlyArray<{ readonly name: string; readonly path: string }>
  readonly localSkillsDir: string
  /** Presence only; contents are never opened. */
  readonly sensitiveFiles: ReadonlyArray<string>
}

/** Tolerant native name: frontmatter `name` when it is a string, else the folder name (tools/skills_tool.py:628). */
const nativeName = (body: string, folder: string): string => {
  const text = body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  if (!text.startsWith("---\n")) return folder
  const end = text.indexOf("\n---", 3)
  if (end < 0) return folder
  try {
    const front = parseYaml(text.slice(4, end), { logLevel: "silent" })
    return front && typeof front === "object" && typeof (front as Record<string, unknown>).name === "string"
      ? String((front as Record<string, unknown>).name)
      : folder
  } catch {
    return folder
  }
}

const exists = (fs: FileSystem.FileSystem, p: string) => fs.exists(p).pipe(Effect.orElseSucceed(() => false))
const isDir = (fs: FileSystem.FileSystem, p: string) =>
  fs.stat(p).pipe(Effect.map((s) => s.type === "Directory"), Effect.orElseSucceed(() => false))

/** Skills under a directory with Hermes' walk exclusions (symlinks followed, bounded, cycle-safe). */
const walkSkills = Effect.fnUntraced(function*(root: string) {
  const fs = yield* FileSystem.FileSystem
  const found: Array<{ name: string; path: string }> = []
  const seen = new Set<string>()
  const stack = [root]
  let visited = 0
  while (stack.length > 0 && visited < WALK_LIMIT) {
    const dir = stack.pop()!
    const real = yield* fs.realPath(dir).pipe(Effect.orElseSucceed(() => dir))
    if (seen.has(real)) continue
    seen.add(real)
    visited++
    const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => [] as Array<string>))
    const hasSkill = entries.includes("SKILL.md")
    if (hasSkill) {
      const body = yield* fs.readFileString(path.join(dir, "SKILL.md")).pipe(Effect.orElseSucceed(() => ""))
      found.push({ name: nativeName(body, path.basename(dir)), path: real })
    }
    for (const entry of [...entries].sort().reverse()) {
      if (EXCLUDED_DIRS.has(entry) || (hasSkill && SUPPORT_DIRS.has(entry))) continue
      const child = path.join(dir, entry)
      if (yield* isDir(fs, child)) stack.push(child)
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path))
})

const asList = (value: unknown): ReadonlyArray<unknown> => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value])
const names = (value: unknown): Array<string> => asList(value).filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean)

/** Read-only inspection of an explicit Hermes profile directory. */
export const inspectHermesTarget = Effect.fnUntraced(function*(target: string) {
  const fs = yield* FileSystem.FileSystem
  if (!path.isAbsolute(target)) return yield* renderError("RENDER_TARGET_NOT_ABSOLUTE", "--target must be an absolute path to an existing Hermes profile directory")
  if (!(yield* isDir(fs, target))) return yield* renderError("RENDER_TARGET_MISSING", `Hermes profile directory not found: ${target}`)
  const home = yield* fs.realPath(target).pipe(Effect.orElseSucceed(() => target))
  const configFile = path.join(home, "config.yaml")
  const localSkillsDir = path.join(home, "skills")
  const configPresent = yield* exists(fs, configFile)
  const markers = ["config.yaml", "skills", ".env", "SOUL.md"]
  const recognized = (yield* Effect.forEach(markers, (m) => exists(fs, path.join(home, m)))).some(Boolean)
  if (!recognized) return yield* renderError("RENDER_TARGET_UNRECOGNIZED", `not a Hermes profile directory (no config.yaml, skills/, .env or SOUL.md): ${home}`)

  let config: Record<string, unknown> = {}
  if (configPresent) {
    const text = yield* fs.readFileString(configFile).pipe(Effect.mapError(() => renderError("RENDER_TARGET_CONFIG_INVALID", `config.yaml unreadable: ${configFile}`)))
    let parsed: unknown
    try {
      const doc = parseDocument(text, { logLevel: "silent" })
      if (doc.errors.length > 0) throw new Error("invalid")
      parsed = doc.toJS() ?? {}
    } catch {
      return yield* renderError("RENDER_TARGET_CONFIG_INVALID", `config.yaml is not valid YAML (contents not shown): ${configFile}`)
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return yield* renderError("RENDER_TARGET_CONFIG_INVALID", `config.yaml must be a mapping (contents not shown): ${configFile}`)
    }
    config = parsed as Record<string, unknown>
  }
  const skillsCfg = typeof config.skills === "object" && config.skills !== null && !Array.isArray(config.skills) ? config.skills as Record<string, unknown> : {}
  const localReal = yield* fs.realPath(localSkillsDir).pipe(Effect.orElseSucceed(() => localSkillsDir))

  const externalDirs: Array<ExternalDirFact> = []
  for (const entry of asList(skillsCfg.external_dirs)) {
    if (typeof entry !== "string") {
      externalDirs.push({ raw: "<non-string>", resolved: null, kind: "not-a-string", names: [] })
      continue
    }
    const raw = entry.trim()
    if (!raw) continue
    if (raw.includes("$")) {
      externalDirs.push({ raw, resolved: null, kind: "env-reference", names: [] })
      continue
    }
    const expanded = raw === "~" ? os.homedir() : raw.startsWith("~/") ? path.join(os.homedir(), raw.slice(2)) : raw
    const absolute = path.isAbsolute(expanded) ? expanded : path.join(home, expanded)
    if (!(yield* isDir(fs, absolute))) {
      externalDirs.push({ raw, resolved: absolute, kind: "missing", names: [] })
      continue
    }
    const resolved = yield* fs.realPath(absolute).pipe(Effect.orElseSucceed(() => absolute))
    if (resolved === localReal) {
      externalDirs.push({ raw, resolved, kind: "local-skills-dir", names: [] })
      continue
    }
    const skills = yield* walkSkills(resolved)
    const single = yield* exists(fs, path.join(resolved, "SKILL.md"))
    externalDirs.push({ raw, resolved, kind: single ? "single-skill" : skills.length === 0 ? "empty" : "store", names: skills.map((s) => s.name) })
  }

  const platformDisabled: Record<string, ReadonlyArray<string>> = {}
  const pd = skillsCfg.platform_disabled
  if (pd && typeof pd === "object" && !Array.isArray(pd)) {
    for (const [platform, list] of Object.entries(pd as Record<string, unknown>)) platformDisabled[safeKey(platform)] = names(list)
  }
  const otherSkillKeys = Object.entries(skillsCfg)
    .filter(([key]) => !["external_dirs", "disabled", "platform_disabled"].includes(key))
    .map(([key, value]) => ({ key: safeKey(key), value: typeof value === "boolean" || typeof value === "number" ? value : "<omitted>" as const }))
    .sort((a, b) => a.key.localeCompare(b.key))
  const localSkills = (yield* isDir(fs, localSkillsDir)) ? yield* walkSkills(localSkillsDir) : []
  const sensitive = [".env", "SOUL.md", "memories", "auth.json", "sessions"]
  const sensitiveFiles: Array<string> = []
  for (const name of sensitive) if (yield* exists(fs, path.join(home, name))) sensitiveFiles.push(name)

  return {
    target: home,
    configPresent,
    externalDirs,
    disabled: names(skillsCfg.disabled),
    platformDisabled,
    otherSkillKeys,
    otherTopLevelKeys: Object.keys(config).filter((k) => k !== "skills").map(safeKey).sort(),
    localSkills,
    localSkillsDir: localReal,
    sensitiveFiles
  } satisfies HermesTargetFacts
})

/** Hermes version from package metadata (pyproject.toml of the install), never by running `hermes`. */
export const hermesRuntime = Effect.fnUntraced(function*(runtime: string | undefined) {
  const fs = yield* FileSystem.FileSystem
  if (runtime === undefined) return { path: null, version: null, source: "not-provided" } satisfies RuntimeFacts
  const candidates: Array<string> = []
  if (yield* isDir(fs, runtime)) candidates.push(runtime)
  else {
    const real = yield* fs.realPath(runtime).pipe(Effect.orElseSucceed(() => runtime))
    candidates.push(path.resolve(path.dirname(real), "../.."))
    // One hop through the installer's bash wrapper: `exec "<install>/venv/bin/hermes" "$@"`.
    const text = yield* fs.readFileString(runtime).pipe(Effect.orElseSucceed(() => ""))
    const target = /^exec "([^"]+\/venv\/bin\/hermes)"/m.exec(text.length < 4096 ? text : "")?.[1]
    if (target) candidates.push(path.resolve(path.dirname(target), "../.."))
  }
  for (const dir of candidates) {
    const text = yield* fs.readFileString(path.join(dir, "pyproject.toml")).pipe(Effect.orElseSucceed(() => ""))
    if (/^name = "hermes-agent"$/m.test(text)) {
      const version = /^version = "([^"]+)"$/m.exec(text)?.[1] ?? null
      return { path: dir, version, source: "package-metadata" } satisfies RuntimeFacts
    }
  }
  return { path: runtime, version: null, source: "unrecognized" } satisfies RuntimeFacts
})

// ---------------------------------------------------------------------------------------------
// Render + diff (pure)
// ---------------------------------------------------------------------------------------------

export type GrantEffect = "listed" | "shadowed-by-local" | "disabled" | "disabled-on-platform"

export interface HermesRender {
  readonly harness: "hermes"
  readonly mode: RenderMode
  readonly host: HostContext
  readonly target: { readonly kind: "hermes-profile"; readonly path: string; readonly configFile: string; readonly configPresent: boolean }
  readonly runtime: RuntimeFacts & { readonly qualifiedAgainst: string; readonly qualified: boolean }
  readonly fragment: { readonly format: "yaml"; readonly text: string; readonly apply: string }
  readonly export: ReturnType<typeof independence>
  readonly strictness: { readonly strict: false; readonly reasons: ReadonlyArray<string> }
  readonly grants: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly path: string
    readonly mountedNow: boolean
    readonly afterApply: GrantEffect
    readonly detail?: string
  }>
  readonly diff: {
    readonly externalDirs: {
      readonly add: ReadonlyArray<string>
      readonly remove: ReadonlyArray<{ readonly raw: string; readonly kind: ExternalDirKind; readonly names: ReadonlyArray<string> }>
      readonly keep: ReadonlyArray<string>
    }
    readonly changed: boolean
  }
  readonly negativeControls: ReadonlyArray<{ readonly raw: string; readonly finding: string }>
  readonly local: { readonly dir: string; readonly count: number; readonly shadows: ReadonlyArray<string> }
  readonly omitted: {
    readonly topLevelKeys: ReadonlyArray<string>
    readonly skillsKeys: HermesTargetFacts["otherSkillKeys"]
    readonly filesNotRead: ReadonlyArray<string>
    readonly mcp: string
  }
  readonly notes: ReadonlyArray<string>
}

const yamlFragment = (dirs: ReadonlyArray<string>) => stringifyYaml({ skills: { external_dirs: [...dirs] } })

/** Pure: desired fragment, semantic diff and diagnostics. Refuses grants Hermes cannot mount as given. */
export const renderHermes = (input: {
  readonly granted: ReadonlyArray<GrantedSkill>
  readonly facts: HermesTargetFacts
  readonly runtime: RuntimeFacts
  readonly host: HostContext
  readonly mode: RenderMode
  readonly stateRoot: string
  readonly mcpSelected: ReadonlyArray<string>
}): HermesRender | RenderError => {
  const { facts, granted } = input
  for (const skill of granted) {
    if (skill.path.includes("$") || skill.path.startsWith("~")) {
      return renderError("RENDER_UNREPRESENTABLE", `skill ${skill.id}: canonical path would be rewritten by Hermes ~/\${VAR} expansion`)
    }
    if (skill.path === facts.localSkillsDir || skill.path.startsWith(`${facts.localSkillsDir}${path.sep}`)) {
      return renderError("RENDER_UNREPRESENTABLE", `skill ${skill.id}: canonical path is inside the profile's local skills dir; it is local, not a grantable external mount`)
    }
  }
  const desired = granted.map((s) => s.path).sort()
  const current = new Set(facts.externalDirs.flatMap((d) => (d.resolved !== null ? [d.resolved] : [])))
  const localNames = new Set(facts.localSkills.map((s) => s.name))
  const disabled = new Set(facts.disabled)
  const grants = [...granted].sort((a, b) => a.id.localeCompare(b.id)).map((skill) => {
    const platforms = Object.entries(facts.platformDisabled).filter(([, list]) => list.includes(skill.name)).map(([p]) => p).sort()
    const afterApply: GrantEffect = localNames.has(skill.name)
      ? "shadowed-by-local"
      : disabled.has(skill.name)
      ? "disabled"
      : platforms.length > 0
      ? "disabled-on-platform"
      : "listed"
    const detail = afterApply === "shadowed-by-local"
      ? `a profile-local skill named ${skill.name} wins (local skills/ is scanned first); remove or rename the local copy`
      : afterApply === "disabled"
      ? `skills.disabled hides ${skill.name}`
      : afterApply === "disabled-on-platform"
      ? `skills.platform_disabled hides ${skill.name} on ${platforms.join(", ")}`
      : undefined
    return { id: skill.id, name: skill.name, path: skill.path, mountedNow: current.has(skill.path), afterApply, ...(detail ? { detail } : {}) }
  })
  const desiredSet = new Set(desired)
  const remove = facts.externalDirs
    .filter((d) => d.resolved === null || !desiredSet.has(d.resolved))
    .map((d) => ({ raw: d.raw, kind: d.kind, names: d.kind === "store" || d.kind === "single-skill" ? d.names : [] }))
  const keep = desired.filter((p) => current.has(p))
  const add = desired.filter((p) => !current.has(p))
  const negativeControls = facts.externalDirs.flatMap((d) =>
    d.kind === "store"
      ? [{ raw: d.raw, finding: `whole-store mount exposes ${d.names.length} skill(s) including ungranted and future additions (A1 violation); replace with single-skill mounts` }]
      : d.kind === "env-reference"
      ? [{ raw: d.raw, finding: "environment reference not evaluated; its exposure is unknown" }]
      : []
  )
  const shadows = grants.filter((g) => g.afterApply === "shadowed-by-local").map((g) => g.name)
  const qualified = input.runtime.version === HERMES_QUALIFIED_VERSION
  return {
    harness: "hermes",
    mode: input.mode,
    host: input.host,
    target: { kind: "hermes-profile", path: facts.target, configFile: path.join(facts.target, "config.yaml"), configPresent: facts.configPresent },
    runtime: { ...input.runtime, qualifiedAgainst: HERMES_QUALIFIED_VERSION, qualified },
    fragment: {
      format: "yaml",
      text: yamlFragment(desired),
      apply: `merge into ${path.join(facts.target, "config.yaml")} (replace skills.external_dirs); hprof writes nothing and restarts nothing`
    },
    export: independence(desired, input.stateRoot),
    strictness: {
      strict: false,
      reasons: [
        `Hermes also lists the profile's ${facts.localSkills.length} local skill(s) under skills/ (bundled, hub and agent-written); external mounts add to them`,
        "skills.disabled hides by name only; it is not a positive allowlist",
        "plugin-provided (namespaced) skills are outside this configuration"
      ]
    },
    grants,
    diff: { externalDirs: { add, remove, keep }, changed: add.length > 0 || remove.length > 0 },
    negativeControls,
    local: { dir: facts.localSkillsDir, count: facts.localSkills.length, shadows },
    omitted: {
      topLevelKeys: facts.otherTopLevelKeys,
      skillsKeys: facts.otherSkillKeys,
      filesNotRead: facts.sensitiveFiles,
      mcp: input.mcpSelected.length > 0
        ? `MCP selection (${input.mcpSelected.length} server(s)) is not rendered for Hermes in this slice; mcp_servers in config.yaml were not inspected or connected`
        : "no MCP selection; mcp_servers in config.yaml were not inspected or connected"
    },
    notes: [
      LIVE_RELOAD_NOTE,
      "Hermes re-reads skills.external_dirs when config.yaml's mtime changes, per process; a long-running gateway may need its own reload.",
      "Curator: eligibility is name-based in 0.17.0 (agent-created = not bundled/hub); its effect on external single-skill mounts is not established. Run `hermes curator pin <name>` for granted skills that must not be archived.",
      "skills.create_dir does not exist in Hermes 0.17.0; agent-written skills always go to the profile's local skills/.",
      ...(qualified ? [] : [`semantics qualified against Hermes ${HERMES_QUALIFIED_VERSION}; target runtime version ${input.runtime.version ?? "unknown"} is unqualified`]),
      ...(input.mode === "describe" ? ["describe mode: report only; the fragment is informational"] : [])
    ]
  }
}
