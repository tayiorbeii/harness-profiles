/** Antigravity reads hooks from `.agents/hooks.json` in every workspace folder, including `--add-dir` folders. */
import { Result } from "effect"
import { hookCommandText, hookError, type SelectedNativeHook } from "../../domain/hooks.ts"
import type { PlanError } from "../../domain/errors.ts"
import { digest } from "../../domain/paths.ts"

const TOOL_EVENTS = new Set(["PreToolUse", "PostToolUse"])
/** Events whose native list holds handlers directly, with no matcher. */
const FLAT_EVENTS = new Set(["SessionStart", "PreInvocation", "PostInvocation", "Stop"])

export const AGY_HOOK_POLICY =
  "Antigravity CLI loads hooks from workspace folders. scripts/agy-agents.ts writes a per-profile hook folder and prints the `agy --agent <profile> --add-dir <folder>` command that loads it."

type HookSpec = Readonly<Record<string, ReadonlyArray<unknown>>>

export const agyHookSpec = (
  hooks: ReadonlyArray<SelectedNativeHook>, platform: NodeJS.Platform = process.platform
): Result.Result<HookSpec, PlanError> => {
  const events: Record<string, Array<unknown>> = {}
  for (const hook of hooks) {
    if ("handler" in hook) return Result.fail(hookError("PLAN_HOOK_UNSUPPORTED", `hook ${hook.id}: Antigravity runs command hooks only`))
    if (hook.matcher !== undefined && FLAT_EVENTS.has(hook.event)) {
      return Result.fail(hookError("PLAN_HOOK_EVENT", `Antigravity has no matcher on ${hook.event}; remove it from hook ${hook.id}`))
    }
    if (hook.options !== undefined && "enabled" in hook.options) {
      return Result.fail(hookError("PLAN_HOOK_UNSUPPORTED", `hook ${hook.id}: Antigravity reads "enabled" on a hook group, not on a command; exclude the hook from the profile instead`))
    }
    // Antigravity runs the text through sh, or cmd.exe on Windows.
    const command = hookCommandText(hook, platform)
    if (Result.isFailure(command)) return Result.fail(command.failure)
    const handler = {
      type: "command", command: command.success,
      ...(hook.timeout === undefined ? {} : { timeout: hook.timeout }),
      ...hook.options
    }
    const grouped = TOOL_EVENTS.has(hook.event) || hook.matcher !== undefined
    const entries = events[hook.event] ??= []
    entries.push(grouped ? { matcher: hook.matcher ?? "*", hooks: [handler] } : handler)
  }
  return Result.succeed(events)
}

const EMPTY = "{}\n"

/** JSON has no comments, so the native hook name carries the checksum that marks an unchanged export. */
export const agyHookFile = (profile: string, spec: HookSpec): string =>
  Object.keys(spec).length === 0
    ? EMPTY
    : `${JSON.stringify({ [`hprof-${profile}-${digest(JSON.stringify(spec))}`]: spec }, null, 2)}\n`

export const ownsAgyHookFile = (profile: string, text: string): boolean => {
  if (text === EMPTY) return true
  try {
    const [spec, ...rest] = Object.values(JSON.parse(text) as Record<string, HookSpec>)
    return spec !== undefined && rest.length === 0 && agyHookFile(profile, spec) === text
  } catch {
    return false
  }
}
