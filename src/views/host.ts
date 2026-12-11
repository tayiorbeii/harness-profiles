/**
 * The small host seam owned views need beyond Effect's FileSystem: directory
 * links with an explicit type (junction on win32; FileSystem.symlink has no
 * type argument), non-recursive empty-directory removal (FileSystem.remove is
 * `rm`, which refuses directories unless recursive), lock-owner identity and
 * liveness, and lock tokens.
 */
import { Context, Effect, Layer } from "effect"
import { type PlatformError, systemError, type SystemErrorTag } from "effect/PlatformError"
import { randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import * as os from "node:os"

export type ProcessState = "alive" | "dead" | "unknown"

export class ViewHost extends Context.Service<ViewHost, {
  readonly identity: { readonly pid: number; readonly host: string }
  readonly newToken: Effect.Effect<string>
  /** `kill(pid, 0)`: success = alive, ESRCH = dead, anything else = unknown. */
  readonly processState: (pid: number) => Effect.Effect<ProcessState>
  /** Link `link` to directory `target` (junction on win32). Never copies. */
  readonly linkDirectory: (target: string, link: string) => Effect.Effect<void, PlatformError>
  /** rmdir: removes only an empty, real directory. */
  readonly removeEmptyDirectory: (directory: string) => Effect.Effect<void, PlatformError>
}>()("hprof/views/ViewHost") {
  static readonly layer: Layer.Layer<ViewHost> = Layer.sync(ViewHost, () =>
    ViewHost.of({
      identity: { pid: process.pid, host: os.hostname() },
      newToken: Effect.sync(randomUUID),
      processState: (pid) =>
        Effect.sync((): ProcessState => {
          try {
            process.kill(pid, 0)
            return "alive"
          } catch (error) {
            return (error as NodeJS.ErrnoException).code === "ESRCH" ? "dead" : "unknown"
          }
        }),
      linkDirectory: (target, link) =>
        Effect.tryPromise({
          try: () => fs.symlink(target, link, process.platform === "win32" ? "junction" : "dir"),
          catch: (error) => hostError("linkDirectory", link, error)
        }),
      removeEmptyDirectory: (directory) =>
        Effect.tryPromise({ try: () => fs.rmdir(directory), catch: (error) => hostError("removeEmptyDirectory", directory, error) })
    })
  )
}

const TAGS: Record<string, SystemErrorTag> = {
  EEXIST: "AlreadyExists",
  ENOENT: "NotFound",
  EPERM: "PermissionDenied",
  EACCES: "PermissionDenied",
  ENOTEMPTY: "Busy",
  EBUSY: "Busy"
}
const hostError = (method: string, path: string, error: unknown): PlatformError =>
  systemError({
    _tag: TAGS[(error as NodeJS.ErrnoException)?.code ?? ""] ?? "Unknown",
    module: "ViewHost",
    method,
    pathOrDescriptor: path,
    cause: error
  })
