import { Result } from "effect"
import type { PlanError } from "../../domain/errors.ts"
import { hookCommandText, hookError, type SelectedNativeHook } from "../../domain/hooks.ts"

/** Codex ignores a matcher on these, so the hook would run more often than the manifest says. */
const UNMATCHED = new Set(["UserPromptSubmit", "Stop", "Interrupt", "PreModelRequest", "PostModelRequest"])
/** Codex parses these handler types and never runs them. */
const SKIPPED = new Set(["prompt", "agent"])

export const CODEX_HOOK_POLICY =
  "Codex session config in the private CODEX_HOME. Codex refuses an event name it does not know. Native review is required for new or changed hooks (/hooks); native managed policy and trusted project hooks still apply."

/** Inline TOML for a JSON value, or undefined when it holds null, which TOML cannot express. */
const toml = (value: unknown): string | undefined => {
  if (typeof value === "string") return JSON.stringify(value).replaceAll("\u007f", "\\u007f")
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (typeof value !== "object" || value === null) return undefined
  if (Array.isArray(value)) {
    const items = value.map(toml)
    return items.includes(undefined) ? undefined : `[${items.join(", ")}]`
  }
  const fields = Object.entries(value).map(([key, item]) => {
    const text = toml(item)
    return text === undefined ? undefined : `${/^[A-Za-z0-9_-]+$/.test(key) ? key : toml(key)} = ${text}`
  })
  return fields.includes(undefined) ? undefined : fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`
}

export const codexHookArgs = (
  hooks: ReadonlyArray<SelectedNativeHook>, platform: NodeJS.Platform = process.platform
): Result.Result<ReadonlyArray<string>, PlanError> => {
  if (hooks.length === 0) return Result.succeed([])
  const groups = new Map<string, Array<string>>()
  for (const hook of hooks) {
    if (hook.matcher !== undefined && UNMATCHED.has(hook.event)) {
      return Result.fail(hookError("PLAN_HOOK_EVENT", `Codex ignores a matcher on ${hook.event}; remove it from hook ${hook.id}`))
    }
    let handler: Readonly<Record<string, unknown>>
    if ("handler" in hook) {
      if (SKIPPED.has(String(hook.handler.type))) {
        return Result.fail(hookError("PLAN_HOOK_UNSUPPORTED", `hook ${hook.id}: Codex does not run ${hook.handler.type} handlers; use a command or mcp_tool`))
      }
      handler = hook.handler
    } else {
      const command = hookCommandText(hook, platform)
      if (Result.isFailure(command)) return Result.fail(command.failure)
      handler = { type: "command", command: command.success, ...(hook.timeout === undefined ? {} : { timeout: hook.timeout }), ...hook.options }
    }
    const group = toml({ ...(hook.matcher === undefined ? {} : { matcher: hook.matcher }), hooks: [handler] })
    if (group === undefined) {
      return Result.fail(hookError("PLAN_HOOK_COMMAND", `hook ${hook.id}: Codex config is TOML, which has no null; remove the null field`))
    }
    groups.set(hook.event, [...(groups.get(hook.event) ?? []), group])
  }
  const overrides = [...groups].map(([event, list]) => `hooks.${event}=[${list.join(", ")}]`)
  if (overrides.some((arg) => Buffer.byteLength(arg, "utf8") > 100_000)) {
    return Result.fail(hookError("PLAN_HOOK_COMMAND", "Codex hook config exceeds 100,000 bytes for one event; shorten the arguments"))
  }
  return Result.succeed(["-c", "features.hooks=true", ...overrides.flatMap((value) => ["-c", value])])
}
