import { Result } from "effect"
import { hookError, shellHookCommand, type SelectedNativeHook } from "../../domain/hooks.ts"
import type { PlanError } from "../../domain/errors.ts"

/** Claude Code ignores a matcher on these, so the hook would run more often than the manifest says. */
const UNMATCHED = new Set([
  "UserPromptSubmit", "Stop", "TeammateIdle", "TaskCreated", "TaskCompleted", "PostToolBatch", "MessageDisplay",
  "CwdChanged", "WorktreeCreate", "WorktreeRemove"
])
/** Claude Code skips prompt and agent handlers on these, and blocks every matching command on PreSkillShellCommand. */
const NO_MODEL_HANDLER = new Set([
  "ConfigChange", "CwdChanged", "DirectoryAdded", "Elicitation", "ElicitationResult", "FileChanged", "InstructionsLoaded", "Interrupt",
  "MessageDisplay", "Notification", "PostCompact", "PostModelSwitch", "PreCompact", "PreModelSwitch", "PreSkillShellCommand", "SessionEnd",
  "SessionStart", "Setup", "StopFailure", "SubagentStart", "WorktreeCreate", "WorktreeRemove"
])
const unsupportedHandler = (event: string, type: unknown): boolean =>
  ((type === "prompt" || type === "agent") && NO_MODEL_HANDLER.has(event)) ||
  (type === "agent" && event === "PermissionRequest") ||
  (type === "http" && event === "SessionStart") || (type !== "command" && event === "Setup")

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
    const handler: Readonly<Record<string, unknown>> = "handler" in hook ? hook.handler : {
      type: "command",
      // With `args`, Claude Code starts the program directly. Windows has no shell quoting both of its shells accept.
      ...(platform === "win32" ? { command: hook.command, args: hook.args ?? [] } : { command: shellHookCommand(hook) }),
      ...(hook.timeout === undefined ? {} : { timeout: hook.timeout }),
      ...hook.options
    }
    if (unsupportedHandler(hook.event, handler.type)) {
      return Result.fail(hookError("PLAN_HOOK_UNSUPPORTED", `hook ${hook.id}: Claude Code does not run ${handler.type} handlers on ${hook.event}`))
    }
    if ("once" in handler) {
      return Result.fail(hookError("PLAN_HOOK_UNSUPPORTED", `hook ${hook.id}: Claude Code honours "once" only in skill frontmatter, so the hook would keep running`))
    }
    const entries = groups[hook.event] ??= []
    entries.push({ ...(hook.matcher === undefined ? {} : { matcher: hook.matcher }), hooks: [handler] })
  }
  return Result.succeed(groups)
}
