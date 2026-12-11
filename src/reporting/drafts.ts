/**
 * One logical, read-only draft review queue over the existing declared
 * Git-backed draft roots (E21; Phase 14). Drafts are grouped by source/origin
 * and by the profiles that name the source as their authoring destination.
 * Nothing is copied, promoted, granted, indexed or persisted; Git state comes
 * from the draft root's own repository (read-only `git status`), and review /
 * promotion stay human/source-owner actions.
 */
import { Effect, FileSystem, Result, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as path from "node:path"
import { fromPlatformError } from "../domain/errors.ts"
import type { Manifest } from "../domain/manifest.ts"
import { decodeUtf8 } from "../domain/paths.ts"
import { inventory, parseFrontmatter } from "../domain/skills.ts"

export type GitState = "untracked" | "modified" | "committed" | "not-a-git-repository" | "unknown"

export interface DraftEntry {
  readonly relative: string
  readonly path: string
  readonly name: string | null
  readonly valid: boolean
  readonly problem: string | null
  readonly git: GitState
  readonly granted: false
  readonly approvedSameName: ReadonlyArray<string>
}

export interface DraftGroup {
  readonly source: string
  readonly origin: string
  readonly owner: string
  readonly draftRoot: string
  readonly authoringFor: ReadonlyArray<string>
  readonly drafts: ReadonlyArray<DraftEntry>
}

export interface DraftQueue {
  readonly groups: ReadonlyArray<DraftGroup>
  readonly total: number
  readonly policy: ReadonlyArray<string>
}

const POLICY = [
  "Read-only queue over declared draftRoot directories; nothing is copied, indexed, promoted or granted.",
  "Drafts are never discovered by curated launches and cannot be granted; use `hprof trial` for one scoped session.",
  "Git state is unknown where configured conversion filters or submodules would require additional helpers; preview does not run them.",
  "Approval is a human/source-owner Git action (move the bundle into the approved root) followed by an explicit grant edit in the manifest."
]

/**
 * Environment for the queue's Git queries: the invoking environment minus variables that a
 * surrounding Git process exports to its hooks/aliases or that redirect/inject state (GIT_DIR,
 * GIT_WORK_TREE, GIT_INDEX_FILE, GIT_CONFIG_PARAMETERS/COUNT/KEY_n/VALUE_n, GIT_TRACE*, GIT_EXEC_PATH,
 * ...). Kept: the user's ordinary discovery and config-file choices, so the same repository and the
 * same global/system config (e.g. safe.directory) apply as in their own `git status`.
 */
const KEPT_GIT_ENV = new Set(["GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"])
export const queueGitEnv = (source: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> => {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    // Case-folded: Windows environment names are case-insensitive (`Git_Dir` is GIT_DIR there).
    const name = key.toUpperCase()
    if (value !== undefined && (!name.startsWith("GIT_") || KEPT_GIT_ENV.has(name))) env[key] = value
  }
  // No optional index refresh writes; no repository fsmonitor hook or daemon (also via -c below).
  env.GIT_OPTIONAL_LOCKS = "0"
  return env
}

/** One read-only Git query in `root`: exit code and stdout. Never runs a repository fsmonitor. */
const git = (root: string, args: ReadonlyArray<string>) =>
  Effect.scoped(Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root, ...args], {
      env: queueGitEnv(),
      extendEnv: false,
      stdin: "ignore",
      stderr: "ignore"
    }))
    const [out, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode], { concurrency: 2 })
    return { code, out }
  }))

/**
 * Porcelain status of one path inside a Git work tree; read-only.
 *
 * `git status` re-reads stat-dirty tracked files through their attributes. Built-in conversions
 * (text/eol/crlf, ident, working-tree-encoding) are kept, so mtime-only changes stay "committed".
 * A tracked file whose `filter` attribute names a configured clean/process driver would make
 * status run that external helper, and a gitlink would make it inspect a submodule repository:
 * both report "unknown" instead of running them.
 */
const gitState = (root: string, relative: string) =>
  Effect.gen(function*() {
    const inside = yield* git(root, ["rev-parse", "--is-inside-work-tree"])
    if (inside.code !== 0) return "not-a-git-repository" as GitState
    const tracked = yield* git(root, ["ls-files", "-z", "--stage", "--", relative])
    if (tracked.code !== 0) return "unknown" as GitState
    const entries = tracked.out.split("\0").filter(Boolean)
    if (entries.some((entry) => entry.startsWith("160000 "))) return "unknown" as GitState
    const paths = entries.map((entry) => entry.slice(entry.indexOf("\t") + 1))
    if (paths.length > 0) {
      // Names only: the helper command values are never collected.
      const drivers = yield* git(root, ["config", "-z", "--name-only", "--get-regexp", "^filter\\..+\\.(clean|process)$"])
      // Exit 1 = no driver configured anywhere.
      if (drivers.code !== 0 && drivers.code !== 1) return "unknown" as GitState
      const configured = new Set(drivers.out.split("\0").filter(Boolean).map((key) => key.slice("filter.".length, key.lastIndexOf("."))))
      if (configured.size > 0) {
        const attrs = yield* git(root, ["check-attr", "-z", "filter", "--", ...paths])
        if (attrs.code !== 0) return "unknown" as GitState
        const fields = attrs.out.split("\0")
        for (let i = 0; i + 2 < fields.length; i += 3) {
          if (configured.has(fields[i + 2]!)) return "unknown" as GitState
        }
      }
    }
    const status = yield* git(root, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all", "--", relative])
    if (status.code !== 0) return "unknown" as GitState
    const lines = status.out.split("\n").filter(Boolean)
    if (lines.length === 0) return "committed" as GitState
    return (lines.every((line) => line.startsWith("??")) ? "untracked" : "modified") as GitState
  }).pipe(Effect.orElseSucceed(() => "unknown" as GitState))

export const draftQueue = Effect.fnUntraced(function*(manifest: Manifest) {
  const fs = yield* FileSystem.FileSystem
  const approved = yield* inventory(manifest)
  const groups: Array<DraftGroup> = []
  for (const [source, spec] of Object.entries(manifest.data.sources).sort(([a], [b]) => a.localeCompare(b))) {
    if (!spec.draftRoot) continue
    const root = yield* fs.realPath(spec.draftRoot).pipe(Effect.mapError(fromPlatformError))
    const drafts: Array<DraftEntry> = []
    for (const entry of [...yield* fs.readDirectory(root).pipe(Effect.mapError(fromPlatformError))].sort()) {
      if (entry.startsWith(".")) continue
      const dir = path.join(root, entry)
      const info = yield* fs.stat(dir).pipe(Effect.mapError(fromPlatformError))
      if (info.type !== "Directory") continue
      const file = path.join(dir, "SKILL.md")
      if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) continue
      const parsed = parseFrontmatter(decodeUtf8(yield* fs.readFile(file).pipe(Effect.mapError(fromPlatformError))))
      const name = Result.isSuccess(parsed) ? parsed.success.name : null
      drafts.push({
        relative: entry,
        path: dir,
        name,
        valid: Result.isSuccess(parsed),
        problem: Result.isFailure(parsed) ? parsed.failure.code : null,
        git: yield* gitState(root, entry),
        granted: false,
        approvedSameName: name === null ? [] : approved.filter((skill) => skill.name === name).map((skill) => skill.path)
      })
    }
    groups.push({
      source,
      origin: spec.origin,
      owner: spec.owner,
      draftRoot: root,
      authoringFor: Object.entries(manifest.data.profiles).filter(([, profile]) => profile.authoring?.source === source).map(([id]) => id).sort(),
      drafts
    })
  }
  return { groups, total: groups.reduce((n, group) => n + group.drafts.length, 0), policy: POLICY } satisfies DraftQueue
})

/** Advisory authoring destination for a profile (no native control enforces it). */
export const authoringAdvice = (manifest: Manifest, profile: string): string | null => {
  const source = manifest.data.profiles[profile]?.authoring?.source
  if (!source) return null
  const draftRoot = manifest.data.sources[source]?.draftRoot
  if (!draftRoot) return null
  return `New skills for profile ${profile}: create them as ${path.join(draftRoot, "<skill-name>", "SKILL.md")}. ` +
    "That draft root is not discovered by curated launches and nothing there is granted automatically; the operator reviews drafts with `hprof drafts`, " +
    "tries one with `hprof trial`, and promotes it through the source's Git workflow plus an explicit grant. " +
    "This is advisory guidance, not filesystem enforcement; the native harnesses have no authoring-destination setting hprof can rely on."
}
