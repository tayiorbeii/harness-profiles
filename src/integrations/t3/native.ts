/** Native provider launch arguments. T3 owns the executable, environment, and approval policy. */
import { Effect } from "effect"
import * as path from "node:path"
import { checkHookCommands, selectHooks, type SelectedNativeHook } from "../../domain/hooks.ts"
import type { Manifest } from "../../domain/manifest.ts"
import { digest } from "../../domain/paths.ts"
import { viewContext } from "../../domain/plan.ts"
import { resolvePrompt } from "../../domain/prompt.ts"
import { resolveProfile } from "../../domain/skills.ts"
import { CLAUDE_PLUGIN_MANIFEST } from "../../native/claude/context.ts"
import { claudeHookSettings } from "../../native/claude/hooks.ts"
import { renderClaudeMcpConfig } from "../../native/claude/mcp.ts"
import { codexInstructionsArg } from "../../native/codex/context.ts"
import { codexHookArgs } from "../../native/codex/hooks.ts"
import { renderCodexMcpOverlays } from "../../native/codex/mcp.ts"
import { NativeVersion } from "../../native/compose.ts"
import { requiredEnvNames, selectMcp } from "../../native/pi/mcp.ts"
import { hookVersionNote } from "../../native/versions.ts"
import { fail, jsonText } from "../../workspace/files.ts"

export const T3NativeAgents = ["claude", "codex"] as const
export type T3NativeAgent = typeof T3NativeAgents[number]

const CODEX_T3_SERVERS = new Set(["t3-code", "t3-code-direct"])
const CLAUDE_PROMPT_FILE = "hprof-profile-prompt.md"

/** T3's tokenizeCliArgs accepts double quotes and escapes for quotes and backslashes.
 * The result is a T3 settings field. No shell interprets it.
 */
const launchArgs = (argv: ReadonlyArray<string>) =>
  argv.map((arg) => /^[A-Za-z0-9_.-]+$/.test(arg) ? arg : '"' + arg.replace(/[\\"]/g, "\\$&") + '"').join(" ")

/** Claude Code namespaces a plugin's servers, so a hook that names the plain server or its tools never runs. */
const pluginHook = (hook: SelectedNativeHook, plugin: string, servers: ReadonlyArray<string>): SelectedNativeHook => {
  const tools = (text: string) =>
    text.replace(/mcp__([A-Za-z0-9_-]+?)(?=__|[^A-Za-z0-9_-]|$)/g, (match, name) => servers.includes(name) ? `mcp__plugin_${plugin}_${name}` : match)
  const fields = <T extends Readonly<Record<string, unknown>>>(native: T): T => typeof native.if === "string" ? { ...native, if: tools(native.if) } : native
  const matcher = hook.matcher === undefined ? {} : { matcher: tools(hook.matcher) }
  if (!("handler" in hook)) return { ...hook, ...matcher, ...(hook.options === undefined ? {} : { options: fields(hook.options) }) }
  const { server, type } = hook.handler
  return {
    ...hook, ...matcher,
    handler: { ...fields(hook.handler), ...(type === "mcp_tool" && servers.includes(String(server)) ? { server: `plugin:${plugin}:${server}` } : {}) }
  }
}

const claudeView = (manifest: Manifest, profile: string, stateRoot: string) => ({
  manifest: manifest.file,
  profile,
  agent: "claude",
  privateRoot: path.join(stateRoot, "integrations", "t3", "claude", profile, "native")
})

export const t3ClaudeView = (manifest: Manifest, profile: string) =>
  Effect.map(viewContext(manifest, profile, "claude"), ({ stateRoot }) => claudeView(manifest, profile, stateRoot))

export const prepareT3Native = Effect.fnUntraced(function*(manifest: Manifest, profileId: string, agent: T3NativeAgent) {
  if (manifest.data.version !== 2) return yield* fail("T3_NATIVE_MANIFEST_VERSION", "T3 native profiles require a version 2 manifest")
  const { stateRoot } = yield* viewContext(manifest, profileId, agent)
  const profile = manifest.data.profiles[profileId]!
  if (profile.agents !== undefined && profile.agents[agent] !== "degraded") {
    return yield* fail("T3_NATIVE_PROFILE_MODE", `${agent} must be enabled in degraded mode for this profile`)
  }
  const { selected, skipped } = yield* resolveProfile(manifest, profileId)
  const mcp = yield* Effect.fromResult(selectMcp(manifest.data.mcp, profile.mcp))
  const hooks = yield* checkHookCommands(selectHooks(manifest.data.hooks, profile.hooks, agent))
  const prompt = yield* resolvePrompt(profile.prompt, agent, stateRoot)
  let version: string | null = null
  if (hooks.length > 0) {
    const target = manifest.data.targets[agent]
    if (!target) return yield* fail("PLAN_TARGET_MISSING", `bind the T3 instance's native ${agent} executable to report its hook version`)
    const versions = yield* NativeVersion
    version = yield* versions.read(target.executable, target.prefixArgs ?? [])
  }
  const hookNote = hooks.length > 0 ? hookVersionNote(agent, version) : null
  const grants = {
    profile: profileId, agent,
    skills: selected.map((skill) => skill.id),
    hooks: hooks.map((hook) => hook.id),
    mcp: mcp.map((server) => server.name),
    requiredMcpEnv: requiredEnvNames(mcp),
    hookVersion: version,
    ...(hookNote === null ? {} : { hookNote })
  }
  if (agent === "codex") {
    if (mcp.some((server) => CODEX_T3_SERVERS.has(server.name))) {
      return yield* fail("T3_NATIVE_MCP_COLLISION", "a selected MCP server uses a reserved T3 Code server name")
    }
    const hookArgs = yield* Effect.fromResult(codexHookArgs(hooks))
    const mcpArgs = yield* Effect.fromResult(renderCodexMcpOverlays(mcp))
    const instructions = yield* Effect.fromResult(codexInstructionsArg(selected, prompt?.text, false))
    const argv = [...hookArgs, ...mcpArgs, ...(instructions === undefined ? [] : ["-c", instructions])]
    const overrideKeys = argv.filter((_, index) => index % 2 === 1).map((arg) => arg.slice(0, arg.indexOf("=")))
    return { report: { ...grants, overrideKeys, launchArgs: launchArgs(argv) }, skipped }
  }

  const plugin = `hprof-${profileId}`
  const grouped = mcp.length > 0 ? hooks.find((hook) => /mcp__[([]/.test(hook.matcher ?? "")) : undefined
  if (grouped !== undefined) {
    return yield* fail("T3_NATIVE_HOOK_MATCHER", `hook ${grouped.id}: Claude Code renames a plugin's MCP tools; write each server in full, as in mcp__one__.*|mcp__two__.*`)
  }
  const hookSettings = yield* Effect.fromResult(claudeHookSettings(hooks.map((hook) => pluginHook(hook, plugin, mcp.map((server) => server.name)))))
  const { mcpServers } = yield* Effect.fromResult(renderClaudeMcpConfig(mcp))
  const generated = [
    { relative: CLAUDE_PLUGIN_MANIFEST, content: jsonText({
      name: plugin,
      version: "0.0.0",
      ...(hookSettings === undefined ? {} : { hooks: hookSettings }),
      ...(mcp.length === 0 ? {} : { mcpServers })
    }) },
    ...(prompt === undefined ? [] : [{ relative: CLAUDE_PROMPT_FILE, content: prompt.text }])
  ]
  const target = claudeView(manifest, profileId, stateRoot)
  const id = digest({ target, generated, selected, version })
  const generation = path.join(path.dirname(target.privateRoot), "generations", id)
  const argv = [
    "--plugin-dir", generation,
    ...(prompt === undefined ? [] : ["--append-system-prompt-file", path.join(generation, CLAUDE_PROMPT_FILE)])
  ]
  return {
    view: { ...target, id, mode: "degraded", capability: { launch: true }, selected, settings: {}, generated },
    report: { ...grants, previewId: id, launchArgs: launchArgs(argv) },
    skipped
  }
})
