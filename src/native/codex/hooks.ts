import { Result } from "effect"
import { PlanError } from "../../domain/errors.ts"
import { shellHookCommand, type SelectedCommandHook } from "../../domain/hooks.ts"

const VERSIONS = ["0.171.0", "0.179.0"]
const MATCHED = new Set(["SessionStart", "PreToolUse", "PermissionRequest", "PostToolUse", "PreCompact", "PostCompact", "SubagentStart", "SubagentStop", "SessionEnd"])
const EVENTS = new Set([...MATCHED, "UserPromptSubmit", "Stop", "Interrupt"])

export const CODEX_HOOK_POLICY =
  "Codex session config in the private CODEX_HOME. Native review is required for new or changed hooks (/hooks); native managed policy and trusted project hooks still apply."

export const codexHookArgs = (hooks: ReadonlyArray<SelectedCommandHook>, version: string | null): Result.Result<ReadonlyArray<string>, PlanError> => {
  if (hooks.length === 0) return Result.succeed([])
  if (process.platform === "win32" || version === null || !VERSIONS.includes(version)) {
    return Result.fail(new PlanError({
      code: "PLAN_HOOK_VERSION",
      message: `Codex command hooks require a POSIX host and Codex ${VERSIONS.join(" or ")}; detected ${version ?? "unknown"} on ${process.platform}`
    }))
  }
  const groups = new Map<string, Array<string>>()
  for (const hook of hooks) {
    if (!EVENTS.has(hook.event) || (hook.matcher !== undefined && !MATCHED.has(hook.event))) {
      return Result.fail(new PlanError({
        code: "PLAN_HOOK_EVENT",
        message: `Codex ${version}: unsupported event or matcher for hook ${hook.id} (${hook.event}); see docs/adapters.md`
      }))
    }
    const command = JSON.stringify(shellHookCommand(hook))
    const timeout = hook.timeout === undefined ? "" : `, timeout = ${hook.timeout}`
    const matcher = hook.matcher === undefined ? "" : `matcher = ${JSON.stringify(hook.matcher)}, `
    const group = `{ ${matcher}hooks = [{ type = "command", command = ${command}${timeout} }] }`
    const list = groups.get(hook.event) ?? []
    list.push(group)
    groups.set(hook.event, list)
  }
  const overrides = [...groups].map(([event, list]) => `hooks.${event}=[${list.join(", ")}]`)
  if (overrides.some((arg) => Buffer.byteLength(arg, "utf8") > 100_000)) {
    return Result.fail(new PlanError({ code: "PLAN_HOOK_COMMAND", message: "Codex hook config exceeds 100,000 bytes for one event; shorten the arguments" }))
  }
  return Result.succeed(["-c", "features.hooks=true", ...overrides.flatMap((value) => ["-c", value])])
}
