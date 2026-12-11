/** Named-launch registration for initialization and reviewed configuration. */
import { Effect, FileSystem } from "effect"
import { isPlatformError } from "effect/PlatformError"
import * as os from "node:os"
import * as path from "node:path"
import type { Manifest } from "../domain/manifest.ts"
import { canonicalPath } from "../domain/plan.ts"
import { fail, jsonText, previewId, readJson } from "./files.ts"

export const registrationFile = () => path.resolve(process.env.HPROF_CONFIG ?? path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "hprof", "default.json"))

const registrationData = (manifest: string, bindings?: string) => ({ version: 1, manifest, ...(bindings ? { bindings } : {}) })

/** Publish a complete registration only after init has created its manifest. */
export const registerInitialManifest = Effect.fnUntraced(function*(manifest: string) {
  const fs = yield* FileSystem.FileSystem
  const file = registrationFile()
  const existing = yield* fs.lstat(file).pipe(Effect.catch((error) => error.reason._tag === "NotFound" ? Effect.succeed(undefined) : Effect.fail(error)))
  if (existing) return false
  const parent = path.dirname(file)
  if ((yield* canonicalPath(parent)) !== parent) return yield* fail("CONFIG_UNSAFE_PATH", "manifest created. Set HPROF_CONFIG to a canonical path before registering it.")
  yield* fs.makeDirectory(parent, { recursive: true })
  const temporary = yield* fs.makeTempDirectoryScoped({ directory: parent, prefix: ".hprof-registration-" })
  const pending = path.join(temporary, "default.json")
  yield* fs.writeFileString(pending, jsonText(registrationData(manifest)), { flag: "wx", mode: 0o600 })
  // An exclusive link leaves an existing default intact even if another init wins the race.
  return yield* fs.link(pending, file).pipe(Effect.as(true), Effect.catch((error) =>
    error.reason._tag === "AlreadyExists" ? Effect.succeed(false) : Effect.fail(error)))
}, Effect.scoped, Effect.mapError((error) => isPlatformError(error)
  ? fail("CONFIG_INIT_REGISTRATION", "manifest created. Short-launch registration failed. Use hprof register with the new manifest.") : error))

export const previewRegistration = Effect.fnUntraced(function*(manifest: Manifest) {
  const fs = yield* FileSystem.FileSystem
  const file = registrationFile()
  const parent = path.dirname(file)
  if ((yield* canonicalPath(parent)) !== parent) return yield* fail("CONFIG_UNSAFE_PATH", "registration requires a canonical parent directory; set HPROF_CONFIG to its canonical spelling and preview again")
  const entry = yield* fs.lstat(file).pipe(Effect.catch((e) => e.reason._tag === "NotFound" ? Effect.succeed(undefined) : Effect.fail(e)))
  if (entry && entry.type !== "File") return yield* fail("CONFIG_UNSAFE_PATH", "registration must be a regular file, not a link or a directory")
  const current = entry ? yield* readJson(file) : undefined
  const before = current?.text ?? null
  const configuration = registrationData(manifest.file, manifest.bindings?.file)
  const after = jsonText(configuration)
  const stored = current?.data
  const unchanged = stored?.version === configuration.version && stored.manifest === configuration.manifest && stored.bindings === configuration.bindings
  return {
    previewId: previewId({ file, before, after, manifest: manifest.fingerprint, bindings: manifest.bindings?.fingerprint }),
    registered: unchanged,
    unchanged,
    file,
    configuration,
    change: { file, before, after }
  }
})
