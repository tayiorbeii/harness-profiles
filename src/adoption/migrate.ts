/**
 * Explicit v1 → v2 manifest migration (E16; Phase 8). Preview is read-only.
 * Every v1 Pi profile keeps v0.1 semantics (`identity: isolated`, the same
 * private native root) unless the operator names it for shared adoption.
 * Writing produces a NEW manifest file (exclusive create) after the caller
 * repeats the preview id; the v1 manifest, private auth/session files and
 * user-created links are never modified, so cutback = keep using the v1 file.
 * Private identity files are classified by entry kind only, never opened.
 */
import { Effect, FileSystem, Option, Result } from "effect"
import { isPlatformError } from "effect/PlatformError"
import * as path from "node:path"
import { AdoptionError, fromPlatformError } from "../domain/errors.ts"
import { type Manifest, type ManifestData, validateManifestData } from "../domain/manifest.ts"
import { applyBindings, BindingsError, splitManifest, validateBindings } from "../domain/bindings.ts"
import { digest } from "../domain/paths.ts"
import { viewContext } from "../domain/plan.ts"

export type EntryKind = "file" | "symlink" | "directory" | "other" | "absent"

export interface ProfileMigration {
  readonly id: string
  readonly privateRoot: string
  readonly existingPrivateState: Readonly<Record<"auth.json" | "models.json" | "mcp-auth.json" | "sessions", EntryKind>>
  readonly identity: "isolated" | "shared"
  readonly reason: string
  readonly viewImpact: string
}

export interface MigrationPreview {
  readonly from: string
  readonly fromVersion: 1
  readonly toVersion: 2
  readonly previewId: string
  readonly profiles: ReadonlyArray<ProfileMigration>
  readonly changes: ReadonlyArray<{ readonly path: string; readonly to: unknown }>
  readonly migrated: ManifestData
  readonly preserved: ReadonlyArray<string>
}

const migrationError = (code: AdoptionError["code"], message: string) => new AdoptionError({ code, message })

const kindOf = Effect.fnUntraced(function*(file: string) {
  const fs = yield* FileSystem.FileSystem
  const info = yield* fs.lstat(file).pipe(
    Effect.map((i): FileSystem.File.Info | undefined => i),
    Effect.catchIf((error) => error.reason._tag === "NotFound", () => Effect.succeed(undefined)),
    Effect.mapError(fromPlatformError)
  )
  if (!info) return "absent" as EntryKind
  return (info.type === "SymbolicLink" ? "symlink" : info.type === "File" ? "file" : info.type === "Directory" ? "directory" : "other") as EntryKind
})

/** Read-only preview of the v2 manifest for `manifest` with the named profiles adopting shared identity. */
export const previewMigration = Effect.fnUntraced(function*(manifest: Manifest, adoptShared: ReadonlyArray<string>) {
  if (manifest.data.version !== 1) return yield* migrationError("MIGRATE_NOT_V1", "manifest is already version 2; nothing to migrate")
  for (const id of adoptShared) {
    if (!Object.hasOwn(manifest.data.profiles, id)) return yield* migrationError("MIGRATE_UNKNOWN_PROFILE", `--adopt-shared names unknown profile: ${id}`)
  }
  const profiles: Array<ProfileMigration> = []
  const migratedProfiles: Record<string, ManifestData["profiles"][string]> = {}
  for (const id of Object.keys(manifest.data.profiles).sort()) {
    const { privateRoot } = yield* viewContext(manifest, id, "pi")
    const state = {
      "auth.json": yield* kindOf(path.join(privateRoot, "auth.json")),
      "models.json": yield* kindOf(path.join(privateRoot, "models.json")),
      "mcp-auth.json": yield* kindOf(path.join(privateRoot, "mcp-auth.json")),
      sessions: yield* kindOf(path.join(privateRoot, "sessions"))
    }
    const shared = adoptShared.includes(id)
    const hasPrivateAuth = state["auth.json"] !== "absent"
    profiles.push({
      id,
      privateRoot,
      existingPrivateState: state,
      identity: shared ? "shared" : "isolated",
      reason: shared
        ? hasPrivateAuth
          ? "explicitly adopted: Pi will use the base auth.json/models.json; the existing private auth.json stays in place, unused and unmodified (cutback: run the v1 manifest)"
          : "explicitly adopted: Pi will use the base auth.json/models.json"
        : hasPrivateAuth
        ? "kept isolated: an existing private identity is present and is preserved"
        : "kept isolated: v0.1 semantics (private native root); adopt shared explicitly with --adopt-shared",
      viewImpact: "the generated settings contract changes: an applied view must be removed (`hprof remove`, which preserves native state) and re-applied with the v2 manifest"
    })
    migratedProfiles[id] = { ...manifest.data.profiles[id]!, native: { pi: shared ? { identity: "shared" } : { identity: "isolated" } } }
  }
  const migrated = { ...manifest.data, version: 2 as const, profiles: migratedProfiles }
  const valid = validateManifestData(migrated)
  if (Result.isFailure(valid)) return yield* migrationError("MIGRATE_INVALID", `migrated manifest would be invalid (${valid.failure.message})`)
  const changes = [
    { path: "version", to: 2 },
    ...profiles.map((p) => ({ path: `profiles.${p.id}.native.pi`, to: { identity: p.identity } }))
  ]
  const preview = {
    from: manifest.file,
    fromVersion: 1 as const,
    toVersion: 2 as const,
    profiles,
    changes,
    migrated: valid.success,
    preserved: [
      "the v1 manifest file (never edited; cutback = keep using it)",
      "private auth.json/models.json/mcp-auth.json/sessions and any user-created links (classified by entry kind only, never opened, moved, copied or deleted)",
      "canonical skill sources, bindings, selections and Pi preferences"
    ]
  }
  return { ...preview, previewId: digest({ manifest: manifest.fingerprint, changes, state: profiles.map((p) => p.existingPrivateState) }) } satisfies MigrationPreview
})

/** Write the previewed v2 manifest to a new file; refuses a changed preview or an existing output. */
export const writeMigration = Effect.fnUntraced(function*(preview: MigrationPreview, expected: string, output: string) {
  const fs = yield* FileSystem.FileSystem
  if (preview.previewId !== expected) return yield* migrationError("MIGRATE_STALE_PREVIEW", "preview changed since it was reviewed; preview again")
  const target = path.resolve(output)
  if (target === preview.from) return yield* migrationError("MIGRATE_IN_PLACE", "write the v2 manifest to a new file; the v1 manifest is never edited")
  const body = new TextEncoder().encode(`${JSON.stringify(preview.migrated, null, 2)}\n`)
  yield* fs.writeFile(target, body, { flag: "wx", mode: 0o600 }).pipe(
    Effect.mapError((error) =>
      error.reason._tag === "AlreadyExists" ? migrationError("MIGRATE_OUTPUT_EXISTS", "output manifest exists; migration never overwrites") : fromPlatformError(error)
    )
  )
  return { written: target, previewId: preview.previewId, cutback: `keep or return to ${preview.from}; nothing else was changed` }
})

// ---------------------------------------------------------------------------
// Split a machine-local manifest into a portable manifest + local bindings (E22)

export interface SplitPreview {
  readonly from: string
  readonly host: string
  readonly previewId: string
  /** JSON pointers of the machine-local values moved into the bindings file. */
  readonly moved: ReadonlyArray<string>
  readonly portable: unknown
  readonly bindings: unknown
  readonly preserved: ReadonlyArray<string>
}

/**
 * Read-only: the portable manifest and the bindings file for `host` that
 * together load to exactly this manifest (checked by resolving them back).
 */
export const previewSplit = Effect.fnUntraced(function*(manifest: Manifest, host: string) {
  if (manifest.bindings !== undefined) {
    return yield* new BindingsError({ code: "BINDINGS_ALREADY_PORTABLE", message: `manifest was loaded with bindings ${manifest.bindings.file}; it is already portable` })
  }
  const { portable, bindings } = splitManifest(manifest.data, host)
  const local = yield* Effect.fromResult(validateBindings(bindings))
  const resolved = yield* Effect.fromResult(applyBindings(portable, local, `bindings:split#${host}`))
  const roundTrip = validateManifestData(resolved.data)
  if (Result.isFailure(roundTrip) || JSON.stringify(roundTrip.success) !== JSON.stringify(manifest.data)) {
    return yield* migrationError("MIGRATE_INVALID", "split would not load back to the same manifest; nothing written")
  }
  const moved = Object.entries(resolved.origins).filter(([, origin]) => origin !== "manifest").map(([pointer]) => pointer)
  const preview = {
    from: manifest.file,
    host,
    moved,
    portable,
    bindings,
    preserved: ["the original manifest file (never edited; cutback = keep using it)", "grants, selections, MCP and native policy (they stay in the portable manifest)"]
  }
  return { ...preview, previewId: digest({ manifest: manifest.fingerprint, host, portable, bindings }) } satisfies SplitPreview
})

/** Write the previewed split as two NEW files (exclusive create); never overwrites, never edits the original. */
export const writeSplit = Effect.fnUntraced(function*(preview: SplitPreview, expected: string, portableOutput: string, bindingsOutput: string) {
  const fs = yield* FileSystem.FileSystem
  if (preview.previewId !== expected) return yield* migrationError("MIGRATE_STALE_PREVIEW", "preview changed since it was reviewed; preview again")
  const portableFile = path.resolve(portableOutput)
  const bindingsFile = path.resolve(bindingsOutput)
  if ([portableFile, bindingsFile].includes(preview.from) || portableFile === bindingsFile) {
    return yield* migrationError("MIGRATE_IN_PLACE", "write the portable manifest and the bindings to two new files; the original is never edited")
  }
  const text = (data: unknown) => `${JSON.stringify(data, null, 2)}\n`
  const create = (file: string, data: unknown) =>
    fs.writeFile(file, new TextEncoder().encode(text(data)), { flag: "wx", mode: 0o600 }).pipe(
      Effect.mapError((error) =>
        error.reason._tag === "AlreadyExists" ? migrationError("MIGRATE_OUTPUT_EXISTS", `output exists; migration never overwrites (${file})`) : fromPlatformError(error)
      )
    )
  if ((yield* fs.exists(portableFile)) || (yield* fs.exists(bindingsFile))) {
    return yield* migrationError("MIGRATE_OUTPUT_EXISTS", "an output exists; migration never overwrites")
  }
  yield* create(bindingsFile, preview.bindings)
  const created = yield* fs.lstat(bindingsFile).pipe(Effect.mapError(fromPlatformError))
  // If the second write fails, remove the bindings file only while it is still the file created
  // above: same device and inode, regular file, AND exactly the bytes written. Inode numbers are
  // reused at once on Linux (overlay/ext4), so dev/ino alone does not identify our file.
  const removeIfOurs = fs.lstat(bindingsFile).pipe(
    Effect.flatMap((now) =>
      now.type === "File" && now.dev === created.dev && Option.isSome(now.ino) && Option.isSome(created.ino) && now.ino.value === created.ino.value
        ? Effect.flatMap(fs.readFileString(bindingsFile), (bytes) => bytes === text(preview.bindings) ? fs.remove(bindingsFile) : Effect.void)
        : Effect.void
    ),
    Effect.ignore
  )
  yield* create(portableFile, preview.portable).pipe(Effect.tapError(() => removeIfOurs))
  return {
    written: { portable: portableFile, bindings: bindingsFile },
    previewId: preview.previewId,
    use: `hprof --bindings ${bindingsFile} <command> ${portableFile} ...  (or HPROF_BINDINGS=${bindingsFile}; host ${preview.host})`,
    cutback: `keep or return to ${preview.from}; nothing else was changed`
  }
}, Effect.mapError((error) => isPlatformError(error) ? fromPlatformError(error) : error))
