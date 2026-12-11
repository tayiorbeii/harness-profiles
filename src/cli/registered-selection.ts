/**
 * The one read of hprof's user-wide registration shared by named launches
 * (`cli/named.ts`) and the T3 adapter (`integrations/t3/registered.ts`):
 * the registered manifest path plus the binding choice, where registered
 * bindings win over the inherited environment unless a `--bindings` choice
 * was already selected. Each caller maps an invalid registration (and read
 * failures) to its own error; nothing here resolves a profile or writes.
 */
import { Effect, Option } from "effect"
import * as os from "node:os"
import * as path from "node:path"
import { type BindingsChoice, SelectedBindings } from "../domain/bindings.ts"
import { readJson } from "../workspace/files.ts"
import { registrationFile } from "../workspace/registration.ts"
import { selectBindings } from "./bindings.ts"

export interface RegisteredSelection {
  readonly file: string
  readonly manifest: string
  /** Binding choice to provide as `SelectedBindings` while loading the manifest. */
  readonly bindings: BindingsChoice | undefined
}

const valid = (registration: any): registration is { version: 1; manifest: string; bindings?: string } =>
  registration?.version === 1 && typeof registration.manifest === "string" && path.isAbsolute(registration.manifest) &&
  (registration.bindings === undefined || (typeof registration.bindings === "string" && path.isAbsolute(registration.bindings)))

/** The current registration, or `undefined` when it is not a valid version-1 registration. Read failures propagate. */
export const registeredSelection = Effect.fnUntraced(function*() {
  const file = registrationFile()
  const registration = (yield* readJson(file)).data
  if (!valid(registration)) return undefined
  const selected = yield* SelectedBindings
  const bindings = selected ?? selectBindings(Option.none(), { ...process.env, ...(registration.bindings ? { HPROF_BINDINGS: registration.bindings } : {}) }, os.hostname(), process.cwd())
  return { file, manifest: registration.manifest, bindings } satisfies RegisteredSelection as RegisteredSelection
})
