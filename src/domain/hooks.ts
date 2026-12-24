/** Explicit executable hook grants, scoped to the native harness named by the definition. */
import { Effect, FileSystem, Result, Schema } from "effect"
import { isAbsoluteWithoutTraversal, isIdentifier } from "./paths.ts"
import { PlanError } from "./errors.ts"
import { looksLikeCredential } from "../native/pi/mcp.ts"

const hookId = Schema.String.check(Schema.makeFilter((id) => isIdentifier(id) || "unsafe hook identifier"))
const ids = Schema.Array(hookId).check(Schema.makeFilter((list) =>
  list.length === new Set(list).size || "duplicate hook identifier"
))
const literal = Schema.String.check(Schema.makeFilter((value) =>
  !/[\p{Cc}\p{Cs}]/u.test(value) || "expected a literal string without control characters or lone surrogates"
))
const absolute = literal.check(Schema.makeFilter((value) => isAbsoluteWithoutTraversal(value) || "expected an absolute executable path without traversal"))
const Agent = Schema.Literals(["codex", "claude", "pi", "omp", "hermes", "antigravity"])
const event = Schema.String.check(Schema.makeFilter((name) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || "expected a native event name"))
/** Native matcher text. Each harness decides whether it reads a name list or a regular expression. */
const matcher = literal.check(Schema.makeFilter((value) => value.length >= 1 && value.length <= 4096 || "expected 1 to 4096 characters"))
/** Fields hprof renders itself; a second value would silently replace the checked one. */
const RENDERED = ["type", "command", "args", "timeout", "matcher", "hooks", "event", "shell"]
const NativeFields = Schema.Record(Schema.String, Schema.Unknown)
const CommandHook = Schema.Struct({
  agent: Agent,
  event,
  command: absolute,
  args: Schema.optionalKey(Schema.Array(literal)),
  matcher: Schema.optionalKey(matcher),
  timeout: Schema.optionalKey(Schema.Int.check(Schema.makeFilter((value) => value >= 1 || "expected a positive number of seconds"))),
  /** Other native handler fields, passed through unchanged, e.g. `async` or `statusMessage`. */
  options: Schema.optionalKey(NativeFields.check(Schema.makeFilter((fields) =>
    !Object.keys(fields).some((key) => RENDERED.includes(key)) || `options cannot set ${RENDERED.join(", ")}`
  )))
})
/** A complete native handler that is not a command, e.g. `http`, `mcp_tool`, `prompt` or `agent`. For Hermes, `http` is an outbound webhook. */
const HandlerHook = Schema.Struct({
  agent: Schema.Literals(["codex", "claude", "hermes"]),
  event,
  matcher: Schema.optionalKey(matcher),
  handler: NativeFields.check(Schema.makeFilter((fields) =>
    typeof fields.type === "string" && fields.type !== "" && fields.type !== "command" || "expected a native handler type other than command"
  ))
})
const MODULE_FILE = /\.[cm]?[jt]s$/
const ModuleHook = Schema.Struct({
  agent: Schema.Literals(["pi", "omp"]),
  module: literal.check(Schema.makeFilter((value) =>
    isAbsoluteWithoutTraversal(value) && MODULE_FILE.test(value) || "expected an absolute JavaScript or TypeScript hook module path without traversal"
  ))
})
const Hook = Schema.Union([ModuleHook, HandlerHook, CommandHook])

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
export type SelectedNativeHook = SelectedCommandHook | (typeof HandlerHook.Type & { readonly id: string })

export const hookError = (code: PlanError["code"], message: string): PlanError => new PlanError({ code, message })

export const unknownHookIds = (catalog: HookCatalog | undefined, ids: ReadonlyArray<string>): ReadonlyArray<string> =>
  ids.filter((id) => !Object.hasOwn(catalog?.definitions ?? {}, id))

export const selectHooks = (catalog: HookCatalog | undefined, selection: HookSelection | undefined, agent: typeof Agent.Type): ReadonlyArray<SelectedHook> =>
  [...new Set([...(catalog?.base ?? []), ...(selection?.add ?? [])])].sort().flatMap((id) => {
    const hook = catalog?.definitions[id]
    return hook?.agent === agent && !selection?.exclude.includes(id) ? [{ id, ...hook }] : []
  })

const SECRET_NAME = /token|secret|passw(?:or)?d|api[-_]?key|private[-_]?key|access[-_]?key|credential|cookie|authorization/i

const SECRET_FIELD = /(?:token|secret|passw(?:or)?d|api[-_]?key|private[-_]?key|access[-_]?key|credentials?|cookie|authorization)$/i
const REFERENCE = /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[^{}]+\})/g

/** True when only references, an authorization scheme and cookie names remain. */
const onlyReferences = (value: string): boolean =>
  value.replace(REFERENCE, "").split(/[;,\s]+/).every((word) => /^(?:basic|bearer|token|[\w.-]+=)?$/i.test(word))

/** Position of the first argument that holds a literal credential, by its shape or by the option before it. */
const secretArg = (args: ReadonlyArray<string>): number | undefined => {
  const found = args.findIndex((arg, index) => {
    if (looksLikeCredential(arg)) return true
    const option = /^--?([^=]+)=(.*)$/s.exec(arg)
    const name = option?.[1] ?? /^--?(.+)$/s.exec(args[index - 1] ?? "")?.[1]
    const value = option?.[2] ?? arg
    // A path names the file that holds the secret; another option means the first one takes no value.
    return name !== undefined && !name.includes("=") && SECRET_FIELD.test(name) && value !== "" && !/^[-$/~.]/.test(value) && !/^[A-Za-z]:[\\/]/.test(value)
  })
  return found < 0 ? undefined : found
}

/** Path of the first literal credential in native handler fields, which plans and launch arguments would expose. */
const secretField = (value: unknown, at: ReadonlyArray<string> = []): string | undefined => {
  if (typeof value === "string") {
    const key = at.filter((name) => !/^\d+$/.test(name)).at(-1) ?? ""
    if (at.at(-2) === "headers") {
      return looksLikeCredential(value.replace(REFERENCE, "")) || (SECRET_NAME.test(key) && !onlyReferences(value)) ? at.join(".") : undefined
    }
    if (SECRET_FIELD.test(key) && !onlyReferences(value)) return at.join(".")
    if (key === "url" && URL.canParse(value)) {
      const url = new URL(value)
      if (url.username || url.password || [...url.searchParams].some(([name, text]) => SECRET_NAME.test(name) || looksLikeCredential(text))) return at.join(".")
    }
    // Prose such as a prompt can mention tokens; a credential is one word.
    return value.split(/\s+/).some(looksLikeCredential) ? at.join(".") : undefined
  }
  if (typeof value !== "object" || value === null) return undefined
  for (const [key, item] of Object.entries(value)) {
    const found = secretField(item, [...at, key])
    if (found !== undefined) return found
  }
  return undefined
}

export const checkHookCommands = Effect.fnUntraced(function*(hooks: ReadonlyArray<SelectedHook>) {
  const commands: Array<SelectedNativeHook> = []
  const fs = yield* FileSystem.FileSystem
  for (const hook of hooks) {
    const secret = "module" in hook ? undefined : secretField("handler" in hook ? hook.handler : hook.options)
    if (secret !== undefined) {
      return yield* hookError("PLAN_HOOK_COMMAND", `hook ${hook.id}: ${secret} holds a literal secret; use the harness's own environment reference`)
    }
    const arg = "command" in hook ? secretArg(hook.args ?? []) : undefined
    if (arg !== undefined) {
      return yield* hookError("PLAN_HOOK_COMMAND", `hook ${hook.id}: args.${arg} holds a literal secret; let the hook read it from its environment or a file`)
    }
    if ("handler" in hook) {
      commands.push(hook)
      continue
    }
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
      return yield* hookError("PLAN_HOOK_UNSUPPORTED", `hook ${hook.id}: ${agent === "pi" ? "Pi uses extension callbacks" : "OMP uses extension-backed hook factories"}; declare a module and register native events inside it`)
    }
    const file = yield* fs.realPath(hook.module).pipe(Effect.orElseSucceed(() => undefined))
    const info = file === undefined ? undefined : yield* fs.stat(file).pipe(Effect.orElseSucceed(() => undefined))
    if (!file || info?.type !== "File" || !MODULE_FILE.test(file)) {
      return yield* hookError("PLAN_HOOK_COMMAND", `hook ${hook.id}: module must resolve to a regular JavaScript or TypeScript file`)
    }
    modules.add(file)
  }
  return [...modules]
})

/** Native shells take command text. Each POSIX word is quoted individually, including empty args. */
export const shellHookCommand = (hook: SelectedCommandHook): string =>
  [hook.command, ...(hook.args ?? [])].map((word) => "'" + word.replaceAll("'", "'\\''") + "'").join(" ")

/**
 * The same text for Windows, where harnesses run it through cmd.exe or split it natively.
 * cmd.exe expands %NAME% inside quotes (and !NAME! with delayed expansion on) and has no portable
 * escape for a quote, so words with any of these return undefined and the caller refuses them.
 */
export const windowsHookCommand = (hook: SelectedCommandHook): string | undefined => {
  const words = [hook.command, ...(hook.args ?? [])]
  return words.some((word) => /["%!]/.test(word)) ? undefined : words.map((word) => `"${word.replace(/\\+$/, "$&$&")}"`).join(" ")
}

/** Command text for this platform, or the reason it cannot be written safely. */
export const hookCommandText = (hook: SelectedCommandHook, platform: NodeJS.Platform): Result.Result<string, PlanError> => {
  if (platform !== "win32") return Result.succeed(shellHookCommand(hook))
  const text = windowsHookCommand(hook)
  if (text === undefined) {
    return Result.fail(hookError("PLAN_HOOK_COMMAND", `hook ${hook.id}: Windows command text cannot hold ", % or !; move that value into the hook's own configuration`))
  }
  // cmd.exe stops at 8191 characters, including the harness's own `cmd.exe /C` prefix.
  return text.length > 8000
    ? Result.fail(hookError("PLAN_HOOK_COMMAND", `hook ${hook.id}: Windows command text exceeds 8000 characters; shorten the arguments`))
    : Result.succeed(text)
}
