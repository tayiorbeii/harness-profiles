/**
 * Read-only Orca bot desired-link render and semantic diff (Phase 13, E20; A3, A8–A10).
 *
 * No Orca install is available locally, so these semantics are PRIOR external observations
 * (docs/implementation/effect-rewrite/render-diff.md, Orca 1.4.271, Linux), attributed and not local
 * receipts:
 * - the bot `skills/` scanner loads real folders with a real SKILL.md; symlinks there are ignored;
 * - direct links `<bot>/.claude/skills/<name>` (Claude runtime) or `<bot>/.agents/skills/<name>`
 *   (OMP runtime) load the whole bundle by name and survive Orca writes;
 * - Orca rewrites SOUL.md by temp-file + rename, so persona links are unsafe (never touched here);
 * - bot records choose an agent type but not a Hermes profile (a Hermes bot used the default
 *   profile); custom executable/argv support is unknown.
 * Nothing is written: the fragment is the list of links an operator may create. Unknown runtime or
 * Hermes binding is refused/reported, never invented.
 */
import { Effect, FileSystem } from "effect"
import * as path from "node:path"
import {
  type GrantedSkill,
  type HostContext,
  independence,
  LIVE_RELOAD_NOTE,
  type RenderError,
  renderError,
  type RenderMode,
  type RuntimeFacts
} from "../hermes/render-common.ts"

export const OrcaBotRuntimes = ["claude", "omp", "hermes"] as const
export type OrcaBotRuntime = typeof OrcaBotRuntimes[number]
export const ORCA_EVIDENCE = "prior external observation (an external contributor, Orca 1.4.271, Linux); not a local receipt"
const LINK_DIR: Record<Exclude<OrcaBotRuntime, "hermes">, string> = { claude: ".claude/skills", omp: ".agents/skills" }

export type EntryKind = "link" | "real-folder" | "file" | "broken-link"
export interface DirEntryFact {
  readonly name: string
  readonly kind: EntryKind
  /** Real path a link resolves to (links only). */
  readonly resolved: string | null
}

export interface OrcaBotFacts {
  readonly target: string
  readonly scanned: ReadonlyArray<DirEntryFact>
  readonly linkDirs: Readonly<Record<string, ReadonlyArray<DirEntryFact>>>
  readonly personaPresent: boolean
  readonly filesNotRead: ReadonlyArray<string>
}

const isDir = (fs: FileSystem.FileSystem, p: string) =>
  fs.stat(p).pipe(Effect.map((s) => s.type === "Directory"), Effect.orElseSucceed(() => false))
const exists = (fs: FileSystem.FileSystem, p: string) => fs.exists(p).pipe(Effect.orElseSucceed(() => false))

const listDir = Effect.fnUntraced(function*(dir: string) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* isDir(fs, dir))) return [] as Array<DirEntryFact>
  const out: Array<DirEntryFact> = []
  for (const name of [...(yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => [] as Array<string>)))].sort()) {
    const full = path.join(dir, name)
    const link = yield* fs.readLink(full).pipe(Effect.map(() => true), Effect.orElseSucceed(() => false))
    if (link) {
      const resolved = yield* fs.realPath(full).pipe(Effect.map((p): string | null => p), Effect.orElseSucceed(() => null))
      out.push({ name, kind: resolved === null ? "broken-link" : "link", resolved })
    } else {
      out.push({ name, kind: (yield* isDir(fs, full)) ? "real-folder" : "file", resolved: null })
    }
  }
  return out
})

/** Read-only inspection of an explicit Orca bot directory. */
export const inspectOrcaBot = Effect.fnUntraced(function*(target: string) {
  const fs = yield* FileSystem.FileSystem
  if (!path.isAbsolute(target)) return yield* renderError("RENDER_TARGET_NOT_ABSOLUTE", "--target must be an absolute path to an existing Orca bot directory")
  if (!(yield* isDir(fs, target))) return yield* renderError("RENDER_TARGET_MISSING", `Orca bot directory not found: ${target}`)
  const bot = yield* fs.realPath(target).pipe(Effect.orElseSucceed(() => target))
  const markers = ["SOUL.md", "skills", ".claude", ".agents"]
  if (!(yield* Effect.forEach(markers, (m) => exists(fs, path.join(bot, m)))).some(Boolean)) {
    return yield* renderError("RENDER_TARGET_UNRECOGNIZED", `not an Orca bot directory (no SOUL.md, skills/, .claude/ or .agents/): ${bot}`)
  }
  const linkDirs: Record<string, ReadonlyArray<DirEntryFact>> = {}
  for (const rel of Object.values(LINK_DIR)) linkDirs[rel] = yield* listDir(path.join(bot, rel))
  const filesNotRead: Array<string> = []
  for (const name of ["SOUL.md", ".env", "memory", "memories"]) if (yield* exists(fs, path.join(bot, name))) filesNotRead.push(name)
  return {
    target: bot,
    scanned: yield* listDir(path.join(bot, "skills")),
    linkDirs,
    personaPresent: yield* exists(fs, path.join(bot, "SOUL.md")),
    filesNotRead
  } satisfies OrcaBotFacts
})

export interface OrcaRender {
  readonly harness: "orca"
  readonly mode: RenderMode
  readonly host: HostContext
  readonly evidence: string
  readonly target: { readonly kind: "orca-bot"; readonly path: string; readonly botRuntime: OrcaBotRuntime }
  readonly runtime: RuntimeFacts
  readonly fragment: {
    readonly format: "links"
    readonly links: ReadonlyArray<{ readonly link: string; readonly target: string }>
    readonly apply: string
  } | null
  readonly export: ReturnType<typeof independence> | null
  readonly strictness: { readonly strict: false; readonly reasons: ReadonlyArray<string> }
  readonly diff: {
    readonly create: ReadonlyArray<string>
    readonly correct: ReadonlyArray<string>
    readonly retarget: ReadonlyArray<{ readonly name: string; readonly current: string | null }>
    readonly blocked: ReadonlyArray<{ readonly name: string; readonly kind: EntryKind; readonly finding: string }>
    readonly ungranted: ReadonlyArray<{ readonly name: string; readonly kind: EntryKind }>
    readonly changed: boolean
  } | null
  readonly scannedSkills: {
    readonly realFolders: ReadonlyArray<string>
    readonly ignoredLinks: ReadonlyArray<string>
    readonly shadows: ReadonlyArray<string>
  }
  readonly unknown: ReadonlyArray<string>
  readonly omitted: { readonly filesNotRead: ReadonlyArray<string>; readonly persona: string; readonly mcp: string }
  readonly notes: ReadonlyArray<string>
}

/** Pure: desired links and diff for an explicit bot runtime. A Hermes-runtime bot is reported, not rendered. */
export const renderOrca = (input: {
  readonly granted: ReadonlyArray<GrantedSkill>
  readonly facts: OrcaBotFacts
  readonly botRuntime: OrcaBotRuntime | undefined
  readonly runtime: RuntimeFacts
  readonly host: HostContext
  readonly mode: RenderMode
  readonly stateRoot: string
  readonly mcpSelected: ReadonlyArray<string>
}): OrcaRender | RenderError => {
  const { facts } = input
  if (input.botRuntime === undefined) {
    return renderError("RENDER_RUNTIME_UNKNOWN", "Orca bot runtime is not recorded where hprof can verify it; pass --bot-runtime claude|omp|hermes explicitly")
  }
  for (const skill of input.granted) {
    if (!/^[A-Za-z0-9._-]+$/.test(skill.name) || skill.name === "." || skill.name === "..") {
      return renderError("RENDER_UNREPRESENTABLE", `skill ${skill.id}: native name is not a safe link name`)
    }
  }
  const realFolders = facts.scanned.filter((e) => e.kind === "real-folder").map((e) => e.name)
  const ignoredLinks = facts.scanned.filter((e) => e.kind === "link" || e.kind === "broken-link").map((e) => e.name)
  const grantedNames = new Set(input.granted.map((s) => s.name))
  const shadows = realFolders.filter((name) => grantedNames.has(name))
  const common = {
    harness: "orca" as const,
    mode: input.mode,
    host: input.host,
    evidence: ORCA_EVIDENCE,
    runtime: input.runtime,
    strictness: {
      strict: false as const,
      reasons: [
        `Orca also loads ${realFolders.length} real folder(s) in the bot's skills/ regardless of grants`,
        "link folders are a by-name convention, not a positive allowlist enforced by the runtime"
      ]
    },
    scannedSkills: { realFolders, ignoredLinks, shadows },
    omitted: {
      filesNotRead: facts.filesNotRead,
      persona: facts.personaPresent ? "SOUL.md present; not read and never linked (Orca replaces it by rename)" : "no SOUL.md",
      mcp: input.mcpSelected.length > 0 ? `MCP selection (${input.mcpSelected.length} server(s)) is not rendered for Orca; nothing was connected` : "no MCP selection"
    }
  }
  if (input.botRuntime === "hermes") {
    return {
      ...common,
      target: { kind: "orca-bot", path: facts.target, botRuntime: "hermes" },
      fragment: null,
      export: null,
      diff: null,
      unknown: [
        "Orca bot records choose the agent type but not a Hermes profile (prior: a Hermes bot used the default profile); hprof does not invent a bot-to-profile binding",
        "custom executable/argv support for Orca bots is unknown"
      ],
      notes: ["Render the Hermes profile the bot actually uses with `hprof render ... hermes --target <profile dir>` once that binding is known.", LIVE_RELOAD_NOTE]
    }
  }
  const linkDir = LINK_DIR[input.botRuntime]
  const present = new Map((facts.linkDirs[linkDir] ?? []).map((e) => [e.name, e]))
  const links = [...input.granted].sort((a, b) => a.name.localeCompare(b.name)).map((s) => ({ link: path.join(facts.target, linkDir, s.name), target: s.path }))
  const create: Array<string> = []
  const correct: Array<string> = []
  const retarget: Array<{ name: string; current: string | null }> = []
  const blocked: Array<{ name: string; kind: EntryKind; finding: string }> = []
  for (const skill of input.granted) {
    const entry = present.get(skill.name)
    if (!entry) create.push(skill.name)
    else if (entry.kind === "link" && entry.resolved === skill.path) correct.push(skill.name)
    else if (entry.kind === "link" || entry.kind === "broken-link") retarget.push({ name: skill.name, current: entry.resolved })
    else blocked.push({ name: skill.name, kind: entry.kind, finding: `a ${entry.kind} already occupies ${linkDir}/${skill.name}; hprof never replaces or copies it` })
  }
  const ungranted = [...present.values()].filter((e) => !grantedNames.has(e.name)).map((e) => ({ name: e.name, kind: e.kind }))
  return {
    ...common,
    target: { kind: "orca-bot", path: facts.target, botRuntime: input.botRuntime },
    fragment: {
      format: "links",
      links,
      apply: `create each symlink at <link> pointing to the canonical skill folder; hprof writes nothing, never edits SOUL.md and never restarts the bot`
    },
    export: independence(links.map((l) => l.target), input.stateRoot),
    diff: {
      create: create.sort(),
      correct: correct.sort(),
      retarget: retarget.sort((a, b) => a.name.localeCompare(b.name)),
      blocked: blocked.sort((a, b) => a.name.localeCompare(b.name)),
      ungranted,
      changed: create.length + retarget.length + blocked.length + ungranted.length > 0
    },
    unknown: ["custom executable/argv support for Orca bots is unknown"],
    notes: [
      `Link folder ${linkDir} for the ${input.botRuntime} runtime and whole-bundle loading are ${ORCA_EVIDENCE}.`,
      "Symlinks placed in the bot's skills/ are ignored by Orca's scanner (prior); use the runtime link folder instead.",
      ...(shadows.length > 0 ? [`Real folders in skills/ with granted names (${shadows.join(", ")}) also load; which copy wins is not established.`] : []),
      LIVE_RELOAD_NOTE
    ]
  }
}
