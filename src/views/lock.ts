/**
 * Writer exclusion for one owned view directory (v0.1 protocol, unchanged).
 *
 * - Primary lock `.lock`: exclusive create of {pid, host, token}; a scoped
 *   resource whose release runs exactly once and unlinks the file only while
 *   it still carries our token.
 * - Recovery takeover (B1): a dead same-host owner's lock may be removed only
 *   while holding the `.lock.takeover` gate, and only if the lock text is still
 *   byte-identical to the record read before the gate. The primary lock is then
 *   acquired by ordinary exclusive create (an ordinary writer may win; we fail
 *   closed) before the gate is released. A leftover gate fails closed.
 *
 * Interruption: acquisition and release are uninterruptible (acquireRelease);
 * the takeover check→unlink→acquire group is uninterruptible. Nothing here
 * waits, so there is no long interruptible section.
 */
import { Effect, Ref, Schema, type Scope } from "effect"
import type { FileSystem } from "effect/FileSystem"
import type { PlatformError } from "effect/PlatformError"
import { type ViewError, viewError } from "./errors.ts"
import { ViewHost } from "./host.ts"
import { exists, files, LockRecord, readJson, readMetadataText, safeDirectory, unlink, writeNew } from "./metadata.ts"

type Requirements = FileSystem | ViewHost

const LOCKED = "view locked; use recover only after the owning process exits"
const GATE_HELD = "recovery takeover gate held; an interrupted gate requires operator inspection with all writers stopped"

/** Exclusive create of a {pid, host, token} record; `onExists` maps the AlreadyExists failure. */
const createRecord = (file: string, onExists: ViewError) =>
  Effect.gen(function*() {
    const host = yield* ViewHost
    const token = yield* host.newToken
    yield* writeNew(file, { pid: host.identity.pid, host: host.identity.host, token }).pipe(
      Effect.catchIf((error) => error.reason._tag === "AlreadyExists", () => Effect.fail(onExists))
    )
    return token
  })

/** Unlink `file` only if it still carries `token`; best effort (a leftover lock fails closed later). */
const releaseIfOurs = (file: string, token: string) =>
  Effect.gen(function*() {
    if (!(yield* exists(file))) return
    const record = yield* readJson(file)
    if ((record as { token?: unknown } | null)?.token === token) yield* unlink(file)
  }).pipe(Effect.ignore)

/** Scoped primary lock for `root`. */
export const acquireLock = (root: string): Effect.Effect<string, ViewError | PlatformError, Requirements | Scope.Scope> => {
  const { lock } = files(root)
  return Effect.acquireRelease(createRecord(lock, viewError("VIEW_LOCKED", LOCKED)), (token) => releaseIfOurs(lock, token))
}

/** Scoped takeover gate with an idempotent early release. */
const acquireGate = (root: string) => {
  const { gate } = files(root)
  return Effect.gen(function*() {
    const held = yield* Ref.make(false)
    const token = yield* Effect.acquireRelease(
      Effect.tap(createRecord(gate, viewError("VIEW_TAKEOVER_GATE_HELD", GATE_HELD)), () => Ref.set(held, true)),
      (token) => Effect.flatMap(Ref.getAndSet(held, false), (was) => was ? releaseIfOurs(gate, token) : Effect.void)
    )
    return { release: Effect.flatMap(Ref.getAndSet(held, false), (was) => was ? releaseIfOurs(gate, token) : Effect.void) }
  })
}

/** Run `body` holding the primary lock of `root` (parents checked/created first). */
export const withLock = <A, E, R>(root: string, body: Effect.Effect<A, E, R>) =>
  Effect.scoped(Effect.gen(function*() {
    yield* safeDirectory(root)
    yield* acquireLock(root)
    return yield* body
  }))

const decodeLock = Schema.decodeUnknownOption(LockRecord)

/** As {@link withLock}, but first take over a lock left by a dead same-host process. */
export const withRecoveryLock = <A, E, R>(root: string, body: Effect.Effect<A, E, R>) =>
  Effect.scoped(Effect.gen(function*() {
    const { lock } = files(root)
    yield* safeDirectory(root)
    if (!(yield* exists(lock))) {
      yield* acquireLock(root)
      return yield* body
    }
    const observed = yield* readMetadataText(lock)
    const gate = yield* acquireGate(root)
    yield* Effect.uninterruptible(Effect.gen(function*() {
      // All hprof takeovers serialize on the gate. Never unlink a record read
      // before the gate unless it is still exactly the same dead-owner record.
      if (!(yield* exists(lock)) || (yield* readMetadataText(lock)) !== observed) {
        return yield* viewError("VIEW_LOCK_CHANGED", "lock changed during recovery; retry from current state")
      }
      const host = yield* ViewHost
      const parsed = yield* Effect.option(Effect.try(() => JSON.parse(observed) as unknown))
      const record = parsed._tag === "Some" ? decodeLock(parsed.value) : parsed
      if (record._tag === "None" || record.value.host !== host.identity.host || !Number.isSafeInteger(record.value.pid) || record.value.pid < 1) {
        return yield* viewError("VIEW_LOCK_OWNER_UNKNOWN", "lock owner unknown; do not remove")
      }
      const state = yield* host.processState(record.value.pid)
      if (state === "alive") return yield* viewError("VIEW_LOCK_OWNER_ALIVE", "lock owner still alive")
      if (state === "unknown") return yield* viewError("VIEW_LOCK_OWNER_UNKNOWN", "lock owner liveness unknown; do not remove")
      yield* unlink(lock)
      // Ordinary writers can win this create; then fail closed without deleting their lock.
      yield* acquireLock(root)
      yield* gate.release
    }))
    return yield* body
  }))
