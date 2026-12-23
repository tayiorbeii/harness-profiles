import { Result } from "effect"
import { shellHookCommand, type SelectedCommandHook } from "../../domain/hooks.ts"
import { type RenderError, renderError } from "./render-common.ts"

// v1.0.4 hermes_cli/plugins.py VALID_HOOKS and agent/shell_hooks.py.
const MATCHED = new Set(["pre_tool_call", "on_tool_start", "post_tool_call"])
const EVENTS = new Set([
  ...MATCHED, "pre_llm_call", "post_llm_call", "pre_verify", "pre_api_request", "post_api_request", "api_request_error",
  "on_session_start", "on_session_end", "on_session_open", "on_session_finalize", "on_session_reset", "on_session_delete",
  "subagent_start", "subagent_stop"
])

export const HERMES_HOOK_POLICY =
  "Merge the selected entries into the target profile's hooks lists. Keep existing entries and consent settings. Hermes handles first-use review and skips hooks without consent."

type HookEntry = { readonly command: string; readonly matcher?: string; readonly timeout?: number }

export const hermesHookFragment = (
  hooks: ReadonlyArray<SelectedCommandHook>, version: string | null
): Result.Result<Readonly<Record<string, ReadonlyArray<HookEntry>>> | undefined, RenderError> => {
  if (!hooks.length) return Result.succeed(undefined)
  if (process.platform === "win32" || (version !== null && version !== "1.0.4")) {
    return Result.fail(renderError("RENDER_UNREPRESENTABLE",
      `Hermes shell hook export is qualified against 1.0.4 on POSIX; detected ${version ?? "unknown"} on ${process.platform}`))
  }
  const groups: Record<string, Array<HookEntry>> = {}
  for (const hook of hooks) {
    if (!EVENTS.has(hook.event) || (hook.matcher !== undefined && !MATCHED.has(hook.event))) {
      return Result.fail(renderError("RENDER_UNREPRESENTABLE",
        `Hermes 1.0.4: unsupported shell hook event or matcher for ${hook.id} (${hook.event}); see docs/adapters.md`))
    }
    if (hook.timeout !== undefined && hook.timeout > 300) {
      return Result.fail(renderError("RENDER_UNREPRESENTABLE", `Hermes 1.0.4: hook ${hook.id} exceeds the 300-second timeout limit`))
    }
    const entries = groups[hook.event] ??= []
    entries.push({
      command: shellHookCommand(hook),
      ...(hook.matcher === undefined ? {} : { matcher: `^(?:${hook.matcher})$` }),
      ...(hook.timeout === undefined ? {} : { timeout: hook.timeout })
    })
  }
  return Result.succeed(groups)
}
