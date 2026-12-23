/** Explicit executable hook grants, scoped to the native harness named by the definition. */
import { Effect, FileSystem, Schema } from "effect"
import { isAbsoluteWithoutTraversal, isIdentifier } from "./paths.ts"
import { PlanError } from "./errors.ts"

const hookId = Schema.String.check(Schema.makeFilter((id) => isIdentifier(id) || "unsafe hook identifier"))
const ids = Schema.Array(hookId).check(Schema.makeFilter((list) =>
  list.length === new Set(list).size || "duplicate hook identifier"
))
const literal = Schema.String.check(Schema.makeFilter((value) =>
  !/[\p{Cc}\p{Cs}]/u.test(value) || "expected a literal string without control characters or lone surrogates"
))
const absolute = literal.check(Schema.makeFilter((value) => isAbsoluteWithoutTraversal(value) || "expected an absolute executable path without traversal"))
const Agent = Schema.Literals(["codex", "claude", "pi", "omp", "hermes", "antigravity"])
const CommandHook = Schema.Struct({
  agent: Agent,
  event: Schema.String.check(Schema.makeFilter((event) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(event) || "expected a native event name")),
  command: absolute,
  args: Schema.optionalKey(Schema.Array(literal)),
  matcher: Schema.optionalKey(Schema.String.check(Schema.makeFilter((matcher) =>
    matcher.length <= 512 && /^[A-Za-z0-9_-]+(?:\|[A-Za-z0-9_-]+)*$/.test(matcher) || "expected literal matcher names separated by |"
  ))),
  timeout: Schema.optionalKey(Schema.Int.check(Schema.makeFilter((value) => value >= 1 && value <= 600 || "expected 1–600 seconds")))
})
const ModuleHook = Schema.Struct({
  agent: Schema.Literals(["pi", "omp"]),
  module: literal.check(Schema.makeFilter((value) =>
    isAbsoluteWithoutTraversal(value) && /\.(?:js|ts)$/.test(value) || "expected an absolute .js or .ts hook module path without traversal"
  ))
})
const Hook = Schema.Union([ModuleHook, CommandHook])

export const HookCatalog = Schema.Struct({
  definitions: Schema.Record(Schema.String, Hook).check(Schema.makeFilter((defs) =>
    Object.keys(defs).filter((key) => !isIdentifier(key)).map((key) => ({ path: [key], issue: "unsafe hook identifier" }))
  )),
  base: ids
})
export type HookCatalog = typeof HookCatalog.Type
export const HookSelection = Schema.Struct({ add: ids, exclude: ids })
export type HookSelection = typeof HookSelection.Type
export type SelectedHook = typeof Hook.Type & { readonly id: string }
export type SelectedCommandHook = typeof CommandHook.Type & { readonly id: string }

export const hookError = (code: PlanError["code"], message: string): PlanError => new PlanError({ code, message })

export const AGY_HOOK_REFUSAL =
  "Antigravity CLI 1.6.1 loads hooks.json from workspace, user or plugin configuration. Its native custom-agent export has no per-agent hooks field."

export const unknownHookIds = (catalog: HookCatalog | undefined, ids: ReadonlyArray<string>): ReadonlyArray<string> =>
  ids.filter((id) => !Object.hasOwn(catalog?.definitions ?? {}, id))

export const selectHooks = (catalog: HookCatalog | undefined, selection: HookSelection | undefined, agent: typeof Agent.Type): ReadonlyArray<SelectedHook> =>
  [...new Set([...(catalog?.base ?? []), ...(selection?.add ?? [])])].sort().flatMap((id) => {
    const hook = catalog?.definitions[id]
    return hook?.agent === agent && !selection?.exclude.includes(id) ? [{ id, ...hook }] : []
  })

export const checkHookCommands = Effect.fnUntraced(function*(hooks: ReadonlyArray<SelectedHook>) {
  const commands: Array<SelectedCommandHook> = []
  const fs = yield* FileSystem.FileSystem
  for (const hook of hooks) {
    if (!("command" in hook)) return yield* hookError("PLAN_HOOK_UNSUPPORTED", `hook ${hook.id}: this adapter requires a native command hook`)
    const info = yield* fs.stat(hook.command).pipe(Effect.orElseSucceed(() => undefined))
    if (info?.type !== "File" || (process.platform !== "win32" && (info.mode & 0o111) === 0)) {
      return yield* new PlanError({ code: "PLAN_HOOK_COMMAND", message: `hook ${hook.id}: command must be an existing executable file` })
    }
    commands.push(hook)
  }
  return commands
})

/** Pi and OMP register lifecycle callbacks inside native extension factories. */
export const resolveHookModules = Effect.fnUntraced(function*(hooks: ReadonlyArray<SelectedHook>, agent: "pi" | "omp") {
  const fs = yield* FileSystem.FileSystem
  const modules = new Set<string>()
  for (const hook of hooks) {
    if (!("module" in hook)) {
      return yield* hookError("PLAN_HOOK_UNSUPPORTED", `hook ${hook.id}: ${agent === "pi" ? "Pi 1.4.0 uses extension callbacks" : "OMP 19.4.1 uses extension-backed hook factories"}; declare a module and register native events inside it`)
    }
    const file = yield* fs.realPath(hook.module).pipe(Effect.orElseSucceed(() => undefined))
    const info = file === undefined ? undefined : yield* fs.stat(file).pipe(Effect.orElseSucceed(() => undefined))
    if (!file || info?.type !== "File" || !/\.(?:js|ts)$/.test(file)) {
      return yield* hookError("PLAN_HOOK_COMMAND", `hook ${hook.id}: module must resolve to a regular .js or .ts file`)
    }
    modules.add(file)
  }
  return [...modules]
})

/** Native shells take command text. Each POSIX word is quoted individually, including empty args. */
export const shellHookCommand = (hook: SelectedCommandHook): string =>
  [hook.command, ...(hook.args ?? [])].map((word) => "'" + word.replaceAll("'", "'\\''") + "'").join(" ")
