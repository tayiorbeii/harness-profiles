import { Result } from "effect"
import { hookError, shellHookCommand, type SelectedCommandHook } from "../../domain/hooks.ts"
import type { PlanError } from "../../domain/errors.ts"

const MATCHED = new Set([
  "SessionStart", "SessionEnd", "Setup", "PreToolUse", "PermissionRequest", "PostToolUse", "PostToolUseFailure",
  "SubagentStart", "SubagentStop", "Notification", "PreCompact", "PostCompact"
])
const EVENTS = new Set([...MATCHED, "UserPromptSubmit", "Stop", "TeammateIdle", "TaskCompleted"])
export const CLAUDE_HOOK_POLICY =
  "Claude Code loads the selected command hooks from the generation settings. Its native managed settings, permissions and hook policy still apply."

export const claudeHookSettings = (
  hooks: ReadonlyArray<SelectedCommandHook>
): Result.Result<Readonly<Record<string, unknown>> | undefined, PlanError> => {
  if (!hooks.length) return Result.succeed(undefined)
  if (process.platform === "win32") {
    return Result.fail(hookError("PLAN_HOOK_UNSUPPORTED", "Claude Code command hooks require a POSIX host"))
  }
  const groups: Record<string, Array<unknown>> = {}
  for (const hook of hooks) {
    if (!EVENTS.has(hook.event) || (hook.matcher !== undefined && !MATCHED.has(hook.event))) {
      return Result.fail(hookError("PLAN_HOOK_EVENT", `Claude Code: unsupported event or matcher for hook ${hook.id} (${hook.event}); see docs/adapters.md`))
    }
    const entries = groups[hook.event] ??= []
    entries.push({
      ...(hook.matcher === undefined ? {} : { matcher: hook.matcher }),
      hooks: [{ type: "command", command: shellHookCommand(hook), ...(hook.timeout === undefined ? {} : { timeout: hook.timeout }) }]
    })
  }
  return Result.succeed(groups)
}
