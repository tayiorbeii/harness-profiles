/**
 * CLI edge for local bindings: the global `--bindings <file>` setting, the
 * app-config environment fallback (HPROF_BINDINGS) and this machine's host
 * label (HPROF_HOST, else the OS hostname). `withSelectedBindings` bridges the
 * choice into the domain `SelectedBindings` reference for a command, so every
 * manifest load in that command resolves the same bindings.
 */
import { Effect, Option } from "effect"
import { Command, Flag, GlobalFlag } from "effect/cli"
import * as os from "node:os"
import * as path from "node:path"
import { type BindingsChoice, SelectedBindings } from "../domain/bindings.ts"

export const BINDINGS_ENV = "HPROF_BINDINGS"
export const HOST_ENV = "HPROF_HOST"

export const BindingsSetting = GlobalFlag.Setting("bindings")({
  flag: Flag.String("bindings").pipe(
    Flag.optional,
    Flag.withDescription(`Local bindings file mapping the manifest's logical ids to this machine (else $${BINDINGS_ENV})`)
  )
})

/** Pure: flag, then environment, then none. Relative paths resolve against the invocation cwd. */
export const selectBindings = (
  flag: Option.Option<string>,
  env: Readonly<Record<string, string | undefined>>,
  hostname: string,
  cwd: string
): BindingsChoice | undefined => {
  const fromEnv = env[BINDINGS_ENV]
  const picked = Option.isSome(flag)
    ? { file: flag.value, selectedBy: "flag" as const }
    : fromEnv
    ? { file: fromEnv, selectedBy: `env:${BINDINGS_ENV}` as const }
    : undefined
  if (picked === undefined) return undefined
  const label = env[HOST_ENV]
  return {
    file: path.resolve(cwd, picked.file),
    selectedBy: picked.selectedBy,
    host: label ? { label, selectedBy: `env:${HOST_ENV}` } : { label: os.hostname(), selectedBy: "hostname" }
  }
}

/** Provide the selected bindings to one command's handler. */
export const withSelectedBindings = <Name extends string, Input, ContextInput, E, R>(
  command: Command.Command<Name, Input, ContextInput, E, R>
) =>
  Command.provideEffect(
    command,
    SelectedBindings,
    Effect.map(Effect.service(BindingsSetting), (flag) => selectBindings(flag, process.env, os.hostname(), process.cwd()))
  )
