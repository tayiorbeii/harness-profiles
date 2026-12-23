import { Result } from "effect"
import { hookError, shellHookCommand, type SelectedCommandHook } from "../../domain/hooks.ts"
import type { PlanError } from "../../domain/errors.ts"
import { atLeast } from "../versions.ts"

const MATCHED = new Set([
  "SessionStart", "SessionEnd", "Setup", "PreToolUse", "PermissionRequest", "PostToolUse", "PostToolUseFailure",
  "SubagentStart", "SubagentStop", "Notification", "PreCompact", "PostCompact"
])
const EVENTS = new Set([...MATCHED, "UserPromptSubmit", "Stop", "TeammateIdle", "TaskCompleted"])
export const CLAUDE_HOOK_POLICY =
  "Claude Code loads the selected command hooks from the generation settings. Its native managed settings, permissions and hook policy still apply."

export const claudeHookSettings = (
  hooks: ReadonlyArray<SelectedCommandHook>, version: string | null
): Result.Result<Readonly<Record<string, unknown>> | undefined, PlanError> => {
  if (!hooks.length) return Result.succeed(undefined)
  if (process.platform === "win32" || version === null || !atLeast(version, "2.1.333")) {
    return Result.fail(hookError("PLAN_HOOK_VERSION", `Claude Code command hooks require a POSIX host and Claude Code 2.1.333 or later; detected ${version ?? "unknown"} on ${process.platform}`))
  }
  const groups: Record<string, Array<unknown>> = {}
  for (const hook of hooks) {
    if (!EVENTS.has(hook.event) || (hook.matcher !== undefined && !MATCHED.has(hook.event))) {
      return Result.fail(hookError("PLAN_HOOK_EVENT", `Claude Code ${version}: unsupported event or matcher for hook ${hook.id} (${hook.event}); see docs/adapters.md`))
    }
    const entries = groups[hook.event] ??= []
    entries.push({
      ...(hook.matcher === undefined ? {} : { matcher: hook.matcher }),
      hooks: [{ type: "command", command: shellHookCommand(hook), ...(hook.timeout === undefined ? {} : { timeout: hook.timeout }) }]
    })
  }
  return Result.succeed(groups)
}
