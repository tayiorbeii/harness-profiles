/** Optional default-discovery cleanup. A reference may be removed only if every
 * profile resolves independently of its lexical path. Real directories are proposals,
 * not candidates for recursive deletion or automatic ownership transfer. */
import { Effect, FileSystem } from "effect"
import { isPlatformError } from "effect/PlatformError"
import * as path from "node:path"
import { fromPlatformError } from "../domain/errors.ts"
import { loadManifest } from "../domain/manifest.ts"
import { inside } from "../domain/paths.ts"
import { resolveProfile } from "../domain/skills.ts"
import { viewContext } from "../domain/plan.ts"
import { discoverSkills } from "./discovery.ts"
import { approved, fail, jsonText, previewId } from "./files.ts"

export const previewCleanup = Effect.fnUntraced(function*(file: string, profile: string, roots: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const manifest = yield* loadManifest(file)
  const selection = yield* resolveProfile(manifest, profile)
  const profiles = []
  for (const id of Object.keys(manifest.data.profiles).sort()) {
    const resolved = yield* resolveProfile(manifest, id)
    profiles.push({ id, skills: resolved.selected.map((s) => ({ id: s.id, path: s.path, fingerprint: s.fingerprint })) })
  }
  const discovery = yield* discoverSkills(roots)
  const operations: Array<{ reference: string; canonical: string; target: string | null; action: "unlink" | "propose relocation" | "preserve"; reason: string }> = []
  for (const selected of selection.selected) {
    const discovered = discovery.skills.find((s) => s.path === selected.path)
    for (const reference of discovered?.references ?? []) {
      const info = yield* fs.lstat(reference)
      const lexicalDependency = Object.values(manifest.data.sources).some((source) => inside(reference, path.resolve(source.root)) || source.draftRoot && inside(reference, path.resolve(source.draftRoot))) ||
        Object.values(manifest.data.bindings).some((binding) => inside(reference, path.resolve(manifest.data.sources[binding.source]!.root, binding.path)))
      const canonicalParent = (yield* fs.realPath(path.dirname(reference))) === path.dirname(reference)
      const link = info.type === "SymbolicLink"
      operations.push({ reference, canonical: selected.path, target: link ? yield* fs.readLink(reference) : null,
        action: !link ? "propose relocation" : lexicalDependency || !canonicalParent ? "preserve" : "unlink",
        reason: !link ? "Canonical directory is in default discovery. Choose a user-owned non-default Git source and rebind affected profiles before moving it; never move installer-owned bytes automatically."
          : lexicalDependency ? "An explicit source or binding depends on this path. Rebind it before unlinking."
          : !canonicalParent ? "Discovery root uses a directory link; individual child references cannot safely be removed through it."
          : "Only this default-discovery link is removed; the canonical bundle and all explicit profile paths remain." })
    }
  }
  const context = yield* viewContext(manifest, profile, "pi")
  const report = { manifest: manifest.file, manifestFingerprint: manifest.fingerprint, profile, roots: [...roots], profiles, operations,
    stateRoot: context.stateRoot, discoveryIssues: discovery.issues,
    remainingDefaultExposure: operations.filter((op) => op.action !== "unlink").map((op) => op.reference),
    warning: "This previews only the scanned roots. Project/plugin/other native discovery may still expose skills. Cleanup is not a security boundary; no real directory is moved or deleted." }
  return { ...report, previewId: previewId(report) }
}, Effect.mapError((e) => isPlatformError(e) ? fromPlatformError(e) : e))

export const applyCleanup = Effect.fnUntraced(function*(preview: Effect.Success<ReturnType<typeof previewCleanup>>, expected: string) {
  const fs = yield* FileSystem.FileSystem
  yield* approved(preview.previewId, expected)
  const fresh = yield* previewCleanup(preview.manifest, preview.profile, preview.roots)
  yield* approved(fresh.previewId, expected)
  const links = fresh.operations.filter((op) => op.action === "unlink")
  if (!links.length) return { removed: [], remainingDefaultExposure: fresh.remainingDefaultExposure, unchanged: true }
  if ((yield* fs.realPath(path.dirname(fresh.manifest))) !== path.dirname(fresh.manifest)) return yield* fail("CLEANUP_UNSAFE_PATH", "manifest parent must be canonical")
  yield* fs.makeDirectory(fresh.stateRoot, { recursive: true })
  if ((yield* fs.realPath(fresh.stateRoot)) !== fresh.stateRoot) return yield* fail("CLEANUP_UNSAFE_PATH", "cleanup state root changed")
  const journal = path.join(fresh.stateRoot, "default-cleanup.lock.json")
  const receipt = path.join(fresh.stateRoot, `default-cleanup-${expected}.json`)
  yield* fs.writeFileString(journal, jsonText({ previewId: expected, links, recovery: "Inspect each reference. Restore only missing links from their recorded literal target if desired. Never replace a new file/link. Resolve this journal before another cleanup." }), { flag: "wx", mode: 0o600 }).pipe(
    Effect.mapError(() => fail("CLEANUP_BUSY", "an unfinished cleanup exists; inspect its journal before retrying")))
  for (const op of links) {
    if ((yield* fs.realPath(path.dirname(op.reference))) !== path.dirname(op.reference) || (yield* fs.lstat(op.reference)).type !== "SymbolicLink" ||
      (yield* fs.readLink(op.reference)) !== op.target || (yield* fs.realPath(op.reference)) !== op.canonical) return yield* fail("CLEANUP_DRIFT", "default reference changed; cleanup stopped with a recovery journal")
    yield* fs.remove(op.reference)
  }
  yield* fs.rename(journal, receipt)
  return { removed: links.map((op) => op.reference), remainingDefaultExposure: fresh.remainingDefaultExposure, receipt,
    preserved: "Canonical skills, explicit profiles, auth/session files. No default references are restored by profile deletion." }
}, Effect.mapError((e) => isPlatformError(e) ? fromPlatformError(e) : e))
