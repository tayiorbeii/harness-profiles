/** Small optimistic file transactions. Hprof writers serialize on the manifest;
 * interrupted transactions retain an inspectable journal and refuse further writes. */
import { Effect, FileSystem, Schema } from "effect"
import { isPlatformError } from "effect/PlatformError"
import * as path from "node:path"
import { randomUUID } from "node:crypto"
import { fromPlatformError } from "../domain/errors.ts"
import { digest } from "../domain/paths.ts"

export class WorkspaceError extends Schema.TaggedError<WorkspaceError>()("WorkspaceError", {
  code: Schema.String,
  message: Schema.String
}) {}
export const fail = (code: string, message: string) => new WorkspaceError({ code, message })
export const jsonText = (data: unknown) => `${JSON.stringify(data, null, 2)}\n`
export const readJson = Effect.fnUntraced(function*(file: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file)
  const data = yield* Effect.try({ try: () => JSON.parse(text), catch: () => fail("CONFIG_NOT_JSON", "configuration must be JSON (contents withheld)") })
  return { text, data }
}, Effect.mapError((e) => isPlatformError(e) ? fromPlatformError(e) : e))

export interface Change { readonly file: string; readonly before: string | null; readonly after: string }

export const verifyChanges = Effect.fnUntraced(function*(changes: ReadonlyArray<Change>) {
  const fs = yield* FileSystem.FileSystem
  for (const change of changes) {
    const absolute = path.resolve(change.file)
    if (absolute !== change.file || (yield* fs.realPath(path.dirname(absolute))) !== path.dirname(absolute)) {
      return yield* fail("CONFIG_UNSAFE_PATH", "configuration writes require canonical parent directories")
    }
    if (yield* fs.exists(absolute)) {
      if ((yield* fs.lstat(absolute)).type !== "File" || change.before === null || (yield* fs.readFileString(absolute)) !== change.before) {
        return yield* fail("CONFIG_STALE", "configuration changed or is not a regular file; preview again")
      }
    } else if (change.before !== null) return yield* fail("CONFIG_STALE", "configuration disappeared; preview again")
  }
})

export const commitChanges = Effect.fnUntraced(function*(anchor: string, changes: ReadonlyArray<Change>) {
  const fs = yield* FileSystem.FileSystem
  const active = changes.filter((c) => c.before !== c.after)
  if (!active.length) return { unchanged: true }
  yield* verifyChanges(active)
  const journal = `${anchor}.hprof-transaction.json`
  const token = randomUUID()
  const record = jsonText({ token, changes: active, recovery: "Inspect original/proposed bytes. Restore or complete only these configuration files, then remove this journal. Do not rerun an interrupted write blindly." })
  yield* fs.writeFileString(journal, record, { flag: "wx", mode: 0o600 }).pipe(
    Effect.mapError(() => fail("CONFIG_BUSY", "configuration transaction exists; inspect its journal before retrying"))
  )
  // Keep the journal on any failure/crash; it contains the exact originals and proposed bytes.
  yield* verifyChanges(active)
  for (const change of active) {
    const temporary = `${change.file}.hprof-${token}.next`
    yield* fs.writeFileString(temporary, change.after, { flag: "wx", mode: 0o600 })
    yield* fs.rename(temporary, change.file)
  }
  if ((yield* fs.readFileString(journal)) !== record) return yield* fail("CONFIG_BUSY", "configuration journal changed; not removing it")
  yield* fs.remove(journal)
  return { unchanged: false }
}, Effect.mapError((e) => isPlatformError(e) ? fromPlatformError(e) : e))

export const approved = (actual: string, expected: string | undefined) => expected === actual
  ? Effect.void : Effect.fail(fail("CONFIG_PREVIEW_REQUIRED", "apply needs the current reviewed preview id; preview again"))
export const previewId = (value: unknown) => digest(value)
