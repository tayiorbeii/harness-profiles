/**
 * Read-only lookups the T3 adapter consults on every invocation: the current
 * hprof registration pointer, canonical profile identity and the bound Pi
 * package. No profile resolution, apply, writer lock, auth or provider module
 * is touched here.
 *
 * The registration read is the helper shared with `cli/named.ts` launch
 * selection (registered bindings win over the inherited environment).
 */
import { Effect, FileSystem } from "effect"
import * as path from "node:path"
import { SelectedBindings } from "../../domain/bindings.ts"
import { loadManifest, type Manifest } from "../../domain/manifest.ts"
import { PI_PACKAGE_NAME, resolvePiPolicy } from "../../native/pi/context.ts"
import { registeredSelection } from "../../cli/registered-selection.ts"
import { t3Error } from "./roles.ts"

/** Load the manifest named by the current registration, with its registered bindings. */
export const registeredManifest = Effect.fnUntraced(function*() {
  const invalid = () => t3Error("T3_REGISTRATION_INVALID", "register a valid hprof configuration before T3 preparation or launches")
  const registration = yield* registeredSelection().pipe(Effect.mapError(invalid))
  if (!registration) return yield* invalid()
  const manifest = yield* loadManifest(registration.manifest).pipe(Effect.provideService(SelectedBindings, registration.bindings))
  return { registration: registration.file, manifest }
})

/** Canonical profile id for a canonical id or alias (preparation only). */
export const canonicalProfile = (manifest: Manifest, requested: string): string | undefined =>
  Object.hasOwn(manifest.data.profiles, requested)
    ? requested
    : Object.keys(manifest.data.profiles).find((id) => manifest.data.profiles[id]!.aliases?.includes(requested))

/** The pi route is disabled only by an explicit agents restriction without pi. */
export const piRouteEnabled = (manifest: Manifest, profile: string): boolean => {
  const agents = manifest.data.profiles[profile]!.agents
  return agents === undefined || agents.pi !== undefined
}

export type BoundPi =
  | { readonly ok: true; readonly root: string; readonly node: string; readonly version: string }
  | { readonly ok: false; readonly reason: "pi-package-unbound" | "pi-package-invalid"; readonly node?: string }

/** The profile's bound Pi package (manifest/profile `native.pi.package`): name and version from package.json only. */
export const boundPi = Effect.fnUntraced(function*(manifest: Manifest, profile: string) {
  const policy = resolvePiPolicy(manifest.data.native?.pi, manifest.data.profiles[profile]!.native?.pi)
  if (!policy.package) return { ok: false, reason: "pi-package-unbound" } satisfies BoundPi as BoundPi
  const fs = yield* FileSystem.FileSystem
  const meta = yield* fs.readFileString(path.join(policy.package.root, "package.json")).pipe(
    Effect.map((text) => { try { return JSON.parse(text) } catch { return undefined } }),
    Effect.orElseSucceed(() => undefined)
  )
  const { node } = policy.package
  if (meta?.name !== PI_PACKAGE_NAME || typeof meta.version !== "string") return { ok: false, reason: "pi-package-invalid", node } satisfies BoundPi as BoundPi
  // Any version is launched; the session host reports one outside TESTED_PI_HOST_VERSIONS.
  return { ok: true, root: policy.package.root, node, version: meta.version } satisfies BoundPi as BoundPi
})
