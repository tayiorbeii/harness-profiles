import { Result } from "effect"
import { hookCommandText, type SelectedNativeHook } from "../../domain/hooks.ts"
import { type RenderError, renderError } from "./render-common.ts"

// v1.0.4 agent/shell_hooks.py: every other event drops the matcher and runs the hook each time.
const MATCHED = new Set(["pre_tool_call", "on_tool_start", "post_tool_call"])
// v1.0.4 hermes_cli/plugins.py SHELL_UNSUPPORTED_HOOKS.
const PLUGIN_ONLY = new Set(["transform_api_error_classification"])
/** Fields hprof renders itself, and the inline secret that `secret_env` replaces. */
const WEBHOOK_REFUSED = ["events", "matcher", "secret"]

export const HERMES_HOOK_POLICY =
  "Merge the selected entries into the target profile's hooks lists. Keep existing entries and consent settings. Hermes handles first-use review, skips hooks without consent, and warns about an event name it does not know. Webhooks under hooks.outbound need no consent."

type HookEntry = Readonly<Record<string, unknown>>
type HandlerHook = Extract<SelectedNativeHook, { readonly handler: unknown }>

const refuse = (message: string) => Result.fail(renderError("RENDER_UNREPRESENTABLE", message))

/** Hermes matches a regular expression against the whole tool name, and "*" is not one. */
const matcherField = (matcher: string | undefined) => matcher === undefined || matcher === "*" ? {} : { matcher: `^(?:${matcher})$` }

/** One `hooks.outbound` entry. Hermes POSTs the event to the URL and ignores the response. */
const webhook = ({ id, event, matcher, handler: { type, ...fields } }: HandlerHook): Result.Result<HookEntry, RenderError> => {
  if (type !== "http") return refuse(`Hermes: hook ${id} must be a command or an http webhook`)
  const refused = WEBHOOK_REFUSED.find((key) => Object.hasOwn(fields, key))
  if (refused === "secret") return refuse(`Hermes: hook ${id} must name an environment variable in secret_env instead of holding a secret`)
  if (refused !== undefined) return refuse(`Hermes: hook ${id} cannot set ${refused} inside handler; use the hook's own event and matcher`)
  const { url, secret_env, timeout } = fields
  if (typeof url !== "string" || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return refuse(`Hermes: hook ${id} needs an http or https url`)
  if (secret_env !== undefined && !(typeof secret_env === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(secret_env))) {
    return refuse(`Hermes: hook ${id} secret_env must be an environment variable name`)
  }
  if (timeout !== undefined && !(Number.isInteger(timeout) && Number(timeout) >= 1 && Number(timeout) <= 60)) {
    return refuse(`Hermes: hook ${id} webhook timeout must be 1 to 60 whole seconds`)
  }
  return Result.succeed({ name: id, ...fields, events: [event], ...matcherField(matcher) })
}

export const hermesHookFragment = (
  hooks: ReadonlyArray<SelectedNativeHook>, platform: NodeJS.Platform = process.platform
): Result.Result<Readonly<Record<string, ReadonlyArray<HookEntry>>> | undefined, RenderError> => {
  if (!hooks.length) return Result.succeed(undefined)
  const groups: Record<string, Array<HookEntry>> = {}
  const targets = new Set<string>()
  for (const hook of hooks) {
    if (hook.matcher !== undefined && !MATCHED.has(hook.event)) {
      return refuse(`Hermes ignores a matcher on ${hook.event}; remove it from hook ${hook.id}`)
    }
    if ("handler" in hook) {
      const entry = webhook(hook)
      if (Result.isFailure(entry)) return Result.fail(entry.failure)
      // Hermes registers an event and URL once and drops later entries without a message.
      const target = `${hook.event} ${String(entry.success.url).trim()}`
      if (targets.has(target)) return refuse(`Hermes sends ${hook.event} to a URL once, so hook ${hook.id} would be dropped; combine the matchers or use another URL`)
      targets.add(target)
      ;(groups.outbound ??= []).push(entry.success)
      continue
    }
    if (PLUGIN_ONLY.has(hook.event)) return refuse(`Hermes runs ${hook.event} for Python plugins only, not for hook ${hook.id}`)
    if (hook.timeout !== undefined && hook.timeout > 300) return refuse(`Hermes: hook ${hook.id} exceeds the 300-second timeout limit`)
    const command = hookCommandText(hook, platform)
    if (Result.isFailure(command)) return refuse(command.failure.message)
    const entries = groups[hook.event] ??= []
    entries.push({
      command: command.success,
      ...matcherField(hook.matcher),
      ...(hook.timeout === undefined ? {} : { timeout: hook.timeout }),
      ...hook.options
    })
  }
  return Result.succeed(groups)
}
