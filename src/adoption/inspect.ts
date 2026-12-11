/**
 * Read-only inventory of an explicitly supplied existing Pi profile directory
 * and edit guidance. Inventory uses only lstat/readLink/realPath/readDirectory:
 * no file inside the existing profile (auth, settings, sessions, skills) is
 * ever opened. Nothing is adopted, migrated or mutated.
 */
import { Effect, FileSystem } from "effect"
import * as path from "node:path"
import { AdoptionError, fromPlatformError } from "../domain/errors.ts"
import type { Manifest } from "../domain/manifest.ts"
import { isAbsoluteWithoutTraversal } from "../domain/paths.ts"
import { inventory, resolveProfile } from "../domain/skills.ts"

export interface InspectedSkill {
  readonly name: string
  readonly kind: "link" | "real-directory" | "other"
  readonly originalTarget: string | null
  readonly originalContext: string
  readonly observedPath: string | null
  readonly candidates: ReadonlyArray<{ readonly source: string; readonly name: string; readonly owner: string }>
  readonly conflict: string | null
  readonly action: "describe only; existing entry remains unowned"
}

export interface PiInventory {
  readonly profile: string
  readonly dryRun: true
  readonly settings: string
  readonly forbidden: string
  readonly skills: ReadonlyArray<InspectedSkill>
  readonly wholeDirectoryLink?: { readonly originalTarget: string; readonly originalContext: string; readonly action: string }
}

const adoptionError = (code: AdoptionError["code"], message: string) => new AdoptionError({ code, message })

/** lstat that maps "not found" to undefined. */
const lstatOptional = (fs: FileSystem.FileSystem, file: string) =>
  fs.lstat(file).pipe(
    Effect.map((info): FileSystem.File.Info | undefined => info),
    Effect.catchIf((error) => error.reason._tag === "NotFound", () => Effect.succeed(undefined))
  )

export const inspectPi = Effect.fnUntraced(function*(manifest: Manifest, supplied: string) {
  const fs = yield* FileSystem.FileSystem
  if (!isAbsoluteWithoutTraversal(supplied)) {
    return yield* adoptionError("INSPECT_NOT_PROFILE_DIRECTORY", "explicit Pi profile path: expected machine-local absolute path without traversal")
  }
  const root = path.resolve(supplied)
  const rootInfo = yield* lstatOptional(fs, root).pipe(Effect.mapError(fromPlatformError))
  if (rootInfo?.type !== "Directory") return yield* adoptionError("INSPECT_NOT_PROFILE_DIRECTORY", "supply an explicit real Pi profile directory, not a symlink")
  const skillsDir = path.join(root, "skills")
  const known = yield* inventory(manifest)
  const settingsInfo = yield* lstatOptional(fs, path.join(root, "settings.json")).pipe(Effect.mapError(fromPlatformError))
  const metadata = {
    profile: root,
    dryRun: true as const,
    settings: settingsInfo ? "present; contents intentionally not read" : "absent",
    forbidden: "auth/session/token/credential files never opened or enumerated"
  }
  const skillsInfo = yield* lstatOptional(fs, skillsDir).pipe(Effect.mapError(fromPlatformError))
  if (!skillsInfo) return { ...metadata, skills: [] } satisfies PiInventory
  if (skillsInfo.type === "SymbolicLink") {
    const originalTarget = yield* fs.readLink(skillsDir).pipe(Effect.mapError(fromPlatformError))
    return { ...metadata, skills: [], wholeDirectoryLink: { originalTarget, originalContext: root, action: "preserve; no traversal or migration" } } satisfies PiInventory
  }
  if (skillsInfo.type !== "Directory") return yield* adoptionError("INSPECT_SKILLS_NOT_DIRECTORY", "Pi skills entry is not a directory")
  const names = [...yield* fs.readDirectory(skillsDir).pipe(Effect.mapError(fromPlatformError))].sort()
  const skills: Array<InspectedSkill> = []
  for (const name of names) {
    const file = path.join(skillsDir, name)
    const entry = yield* fs.lstat(file).pipe(Effect.mapError(fromPlatformError))
    const isLink = entry.type === "SymbolicLink"
    const originalTarget = isLink ? yield* fs.readLink(file).pipe(Effect.mapError(fromPlatformError)) : null
    const observedPath = yield* fs.realPath(file).pipe(
      Effect.map((real): string | null => real),
      Effect.catchIf((error) => error.reason._tag === "NotFound", () => Effect.succeed(null)),
      Effect.mapError(fromPlatformError)
    )
    const matching = known.filter((skill) => skill.path === observedPath)
    skills.push({
      name,
      kind: isLink ? "link" : entry.type === "Directory" ? "real-directory" : "other",
      originalTarget,
      originalContext: skillsDir,
      observedPath,
      candidates: matching.map((skill) => ({ source: skill.source, name: skill.name, owner: skill.owner })),
      conflict: !observedPath
        ? "broken target"
        : !matching.length
        ? "not a known approved canonical reference; no automatic adoption"
        : known.some((skill) => skill.name === name && skill.path !== observedPath)
        ? "same name has other canonical candidates; explicit binding required"
        : null,
      action: "describe only; existing entry remains unowned"
    })
  }
  return { ...metadata, skills } satisfies PiInventory
})

export const editGuidance = Effect.fnUntraced(function*(manifest: Manifest, profile: string) {
  const resolution = yield* resolveProfile(manifest, profile)
  return {
    skills: resolution.selected.map(({ id, origin, owner, path }) => ({ id, path, origin, updateOwner: owner })),
    baseline: "unknown; no installer/upstream/revision check performed",
    choices: [
      "Replacement: explicitly bind the same stable ID to an existing user-maintained approved canonical bundle; record the ownership decision in your source repository. Do not edit installer-owned bytes or ledgers through hprof.",
      "Variant: author a separately named skill in your existing Git-backed draft source, trial it, then approve it and grant that ID explicitly. Avoid native-name collisions.",
      "Only the existing acquisition owner updates its managed bundle/lock. hprof installs, updates, transfers and promotes nothing.",
      "Selection rollback restores generated references/configuration only, not source bytes, installer updates, auth or sessions."
    ]
  }
})
