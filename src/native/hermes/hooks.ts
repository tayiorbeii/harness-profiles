import { Result } from "effect"
import { hookCommandText, type SelectedNativeHook } from "../../domain/hooks.ts"
import { type RenderError, renderError } from "./render-common.ts"

// v1.0.4 hermes_cli/plugins.py VALID_HOOKS and agent/shell_hooks.py: events that ignore a matcher.
const UNMATCHED = new Set([
  "pre_llm_call", "post_llm_call", "pre_verify", "pre_api_request", "post_api_request", "api_request_error",
  "on_session_start", "on_session_end", "on_session_open", "on_session_finalize", "on_session_reset", "on_session_delete",
  "subagent_start", "subagent_stop"
])

export const HERMES_HOOK_POLICY =
  "Merge the selected entries into the target profile's hooks lists. Keep existing entries and consent settings. Hermes handles first-use review, skips hooks without consent, and warns about an event name it does not know."

type HookEntry = { readonly command: string; readonly matcher?: string; readonly timeout?: number; readonly [option: string]: unknown }

export const hermesHookFragment = (
  hooks: ReadonlyArray<SelectedNativeHook>, platform: NodeJS.Platform = process.platform
): Result.Result<Readonly<Record<string, ReadonlyArray<HookEntry>>> | undefined, RenderError> => {
  if (!hooks.length) return Result.succeed(undefined)
  const groups: Record<string, Array<HookEntry>> = {}
  for (const hook of hooks) {
    if ("handler" in hook) return Result.fail(renderError("RENDER_UNREPRESENTABLE", `Hermes: hook ${hook.id} must be a command`))
    if (hook.matcher !== undefined && UNMATCHED.has(hook.event)) {
      return Result.fail(renderError("RENDER_UNREPRESENTABLE", `Hermes ignores a matcher on ${hook.event}; remove it from hook ${hook.id}`))
    }
    if (hook.timeout !== undefined && hook.timeout > 300) {
      return Result.fail(renderError("RENDER_UNREPRESENTABLE", `Hermes: hook ${hook.id} exceeds the 300-second timeout limit`))
    }
    const command = hookCommandText(hook, platform)
    if (Result.isFailure(command)) return Result.fail(renderError("RENDER_UNREPRESENTABLE", command.failure.message))
    const entries = groups[hook.event] ??= []
    entries.push({
      command: command.success,
      // Hermes matches a regular expression against the whole tool name, and "*" is not one.
      ...(hook.matcher === undefined || hook.matcher === "*" ? {} : { matcher: `^(?:${hook.matcher})$` }),
      ...(hook.timeout === undefined ? {} : { timeout: hook.timeout }),
      ...hook.options
    })
  }
  return Result.succeed(groups)
}
