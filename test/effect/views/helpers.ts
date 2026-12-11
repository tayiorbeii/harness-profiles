// Test edge for owned-view transactions: real Bun filesystem + host, with
// optional fault-injecting FileSystem/ViewHost replacements (the supplied
// services are the seam; nothing global is monkeypatched).
import { BunFileSystem } from "@effect/platform-bun"
import { Effect, FileSystem, Layer } from "effect"
import * as path from "node:path"
import { loadManifest } from "../../../src/domain/manifest.ts"
import { planProfile, type Plan } from "../../../src/domain/plan.ts"
import { ViewHost } from "../../../src/views/host.ts"
import type { Fixture } from "../domain/fixture.ts"

export const realFs: FileSystem.FileSystem = Effect.runSync(
  FileSystem.FileSystem.use((fs) => Effect.succeed(fs)).pipe(Effect.provide(BunFileSystem.layer))
)
export const realHost: ViewHost["Service"] = Effect.runSync(ViewHost.use((h) => Effect.succeed(h)).pipe(Effect.provide(ViewHost.layer)))

export interface Services {
  readonly fs?: Partial<FileSystem.FileSystem>
  readonly host?: Partial<ViewHost["Service"]>
}
export const layer = (services: Services = {}) =>
  Layer.merge(
    Layer.succeed(FileSystem.FileSystem, { ...realFs, ...services.fs } as FileSystem.FileSystem),
    Layer.succeed(ViewHost, ViewHost.of({ ...realHost, ...services.host }))
  )

export const run = <A, E>(effect: Effect.Effect<A, E, any>, services?: Services): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(layer(services))) as Effect.Effect<A, E>)

/** `code: message` of the typed failure; throws if the effect succeeded. */
export const failure = async (effect: Effect.Effect<unknown, any, any>, services?: Services): Promise<string> => {
  const outcome = await run(Effect.match(effect, { onFailure: (e: any) => ({ e }), onSuccess: () => null }), services)
  if (!outcome) throw new Error("expected failure, got success")
  return `${outcome.e.code}: ${outcome.e.message}`
}

export const replan = (f: Fixture, profile = "dev") =>
  Effect.flatMap(loadManifest(f.file), (m) => planProfile(m, profile))
export const current = (f: Fixture, profile = "dev"): Promise<Plan> => run(replan(f, profile))

export const repo = path.resolve(import.meta.dir, "../../..")
const main = path.join(repo, "src/main.ts")
export const hprof = (...args: ReadonlyArray<string>) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
/** Run apply/remove in a child that exits hard (no finalizers) at an injected filesystem step. */
export const crash = (operation: "apply" | "remove", manifest: string, method: "rename" | "remove", suffix: string, code: number) =>
  Bun.spawnSync([process.execPath, path.join(import.meta.dir, "crash.ts"), operation, manifest, method, suffix, String(code)], { stdout: "pipe", stderr: "pipe" }).exitCode

export const linkType = process.platform === "win32" ? "junction" : "dir"
