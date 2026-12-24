import { Result } from "effect"
import { hookError, shellHookCommand, type SelectedNativeHook } from "../../domain/hooks.ts"
import type { PlanError } from "../../domain/errors.ts"

/** Claude Code ignores a matcher on these, so the hook would run more often than the manifest says. */
const UNMATCHED = new Set([
  "UserPromptSubmit", "Stop", "TeammateIdle", "TaskCreated", "TaskCompleted", "PostToolBatch", "MessageDisplay",
  "CwdChanged", "WorktreeCreate", "WorktreeRemove"
])
export const CLAUDE_HOOK_POLICY =
  "Claude Code loads the selected hooks from the generation settings and skips an event name it does not know. Its native managed settings, permissions and hook policy still apply."

export const claudeHookSettings = (
  hooks: ReadonlyArray<SelectedNativeHook>, platform: NodeJS.Platform = process.platform
): Result.Result<Readonly<Record<string, unknown>> | undefined, PlanError> => {
  if (!hooks.length) return Result.succeed(undefined)
  const groups: Record<string, Array<unknown>> = {}
  for (const hook of hooks) {
    if (hook.matcher !== undefined && UNMATCHED.has(hook.event)) {
      return Result.fail(hookError("PLAN_HOOK_EVENT", `Claude Code ignores a matcher on ${hook.event}; remove it from hook ${hook.id}`))
    }
    const handler = "handler" in hook ? hook.handler : {
      type: "command",
      // With `args`, Claude Code starts the program directly. Windows has no shell quoting both of its shells accept.
      ...(platform === "win32" ? { command: hook.command, args: hook.args ?? [] } : { command: shellHookCommand(hook) }),
      ...(hook.timeout === undefined ? {} : { timeout: hook.timeout }),
      ...hook.options
    }
    const entries = groups[hook.event] ??= []
    entries.push({ ...(hook.matcher === undefined ? {} : { matcher: hook.matcher }), hooks: [handler] })
  }
  return Result.succeed(groups)
}
