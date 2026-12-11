/**
 * Claude Code MCP rendering for the hprof MCP selection (same catalog, secret refusal and
 * base/add/exclude semantics as src/native/pi/mcp.ts).
 *
 * Strict route (docs/implementation/effect-rewrite/mcp-phase7-research.md, verified on Claude Code
 * 2.1.74 / 2.1.178 / 2.1.333): `--mcp-config <generated file> --strict-mcp-config` starts only the
 * servers in the file; user (`.claude.json`), local, project `.mcp.json` and plugin MCP are
 * suppressed. Always strict: an empty selection renders `{"mcpServers":{}}`, which starts none.
 * `--mcp-config` is variadic, so the args end its list with `--strict-mcp-config` before any
 * forwarded prompt.
 *
 * Pure: no environment reads, no reference resolution, no command evaluation.
 */
import { Result } from "effect"
import type { LaunchArg } from "../pi/context.ts"
import { configValueParts, McpSelectionError, requiredEnvNames, type PiMcpServerConfig, type SelectedMcpServer } from "../pi/mcp.ts"

export const CLAUDE_MCP_FILE = "hprof-claude-mcp.json"

export type ClaudeMcpServer =
  | { readonly type: "stdio"; readonly command: string; readonly args?: ReadonlyArray<string>; readonly env?: Record<string, string> }
  | { readonly type: "http"; readonly url: string; readonly headers?: Record<string, string> }

export interface ClaudeMcpLaunchContribution {
  /** Placed before forwarded arguments; `{generated}` resolves inside the applied generation. */
  readonly args: ReadonlyArray<LaunchArg>
  readonly generated: ReadonlyArray<{ readonly relative: string; readonly content: string }>
  /** Env names referenced as `${NAME}`; Claude expands them from its own environment at launch. */
  readonly requiredEnv: ReadonlyArray<string>
  readonly servers: ReadonlyArray<string>
  readonly limitations: ReadonlyArray<string>
}

export const CLAUDE_STRICT_UNVERIFIED =
  "Claude strict MCP: claude.ai account connectors and managed-mcp.json were not verified under --strict-mcp-config"

const notPortable = (server: string, rule: string) =>
  Result.fail(new McpSelectionError({ code: "MCP_NOT_PORTABLE", message: `mcp server ${server}: ${rule}` }))

/** Pi template value → Claude `${NAME}` expansion text. Literal `${` would be expanded by Claude, so it is refused. */
const claudeValue = (server: string, field: string, value: string): Result.Result<string, McpSelectionError> => {
  const parts = configValueParts(value)
  if (parts === undefined) return notPortable(server, `${field}: !command values have no Claude MCP equivalent`)
  let out = ""
  for (const part of parts) {
    if ("env" in part) out += `\${${part.env}}`
    else if (part.literal.includes("${")) return notPortable(server, `${field}: literal \${ would be expanded by Claude`)
    else out += part.literal
  }
  return Result.succeed(out)
}

/** Literal fields Claude also expands (`command`, `args`, `url`): they must not contain `${`. */
const claudeLiteral = (server: string, field: string, value: string): Result.Result<string, McpSelectionError> =>
  value.includes("${")
    ? notPortable(server, `${field}: literal \${ would be expanded by Claude`)
    : value.startsWith("~/") || value === "~"
    ? notPortable(server, `${field}: ~ is expanded by Pi but not by Claude; use an absolute path`)
    : Result.succeed(value)

const mapValues = (
  server: string,
  field: string,
  record: Record<string, string> | undefined,
  convert: (server: string, field: string, value: string) => Result.Result<string, McpSelectionError>
): Result.Result<Record<string, string> | undefined, McpSelectionError> => {
  if (record === undefined) return Result.succeed(undefined)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(record)) {
    const r = convert(server, `${field}.${/^[A-Za-z0-9_.-]{1,64}$/.test(key) ? key : "*"}`, value)
    if (Result.isFailure(r)) return Result.fail(r.failure)
    out[key] = r.success
  }
  return Result.succeed(out)
}

/** Fields that only change how Pi presents/reaches tools are dropped; anything that would widen or change access is refused. */
const checkPortable = (name: string, config: PiMcpServerConfig): Result.Result<void, McpSelectionError> => {
  const exposures = [config.exposure, ...Object.values((config.toolExposure as Record<string, string> | undefined) ?? {})]
  if (exposures.includes("hidden")) return notPortable(name, "hidden exposure cannot be enforced by the Claude launch; exclude the server for this profile instead")
  if (config.cwd !== undefined) return notPortable(name, "cwd is not supported by Claude MCP configuration")
  if (config.oauth !== undefined) return notPortable(name, "oauth settings are Pi-specific; Claude uses its own MCP sign-in")
  if (config.auth !== undefined) return notPortable(name, "auth.provider is Pi-specific")
  return Result.succeed(undefined)
}

/** Pure: one selected server as a Claude `mcpServers` entry. */
export const toClaudeServer = (server: SelectedMcpServer): Result.Result<ClaudeMcpServer, McpSelectionError> => {
  const { name, config } = server
  const portable = checkPortable(name, config)
  if (Result.isFailure(portable)) return Result.fail(portable.failure)
  if (typeof config.command === "string") {
    const command = claudeLiteral(name, "command", config.command)
    if (Result.isFailure(command)) return Result.fail(command.failure)
    const args: Array<string> = []
    for (const [i, arg] of ((config.args as ReadonlyArray<string> | undefined) ?? []).entries()) {
      const r = claudeLiteral(name, `args[${i}]`, arg)
      if (Result.isFailure(r)) return Result.fail(r.failure)
      args.push(r.success)
    }
    const env = mapValues(name, "env", config.env as Record<string, string> | undefined, claudeValue)
    if (Result.isFailure(env)) return Result.fail(env.failure)
    return Result.succeed({
      type: "stdio",
      command: command.success,
      ...(config.args === undefined ? {} : { args }),
      ...(env.success === undefined ? {} : { env: env.success })
    })
  }
  const url = claudeLiteral(name, "url", config.url as string)
  if (Result.isFailure(url)) return Result.fail(url.failure)
  const headers = mapValues(name, "headers", config.headers as Record<string, string> | undefined, claudeValue)
  if (Result.isFailure(headers)) return Result.fail(headers.failure)
  return Result.succeed({ type: "http", url: url.success, ...(headers.success === undefined ? {} : { headers: headers.success }) })
}

/** Pure: the exact `--mcp-config` document for the selected servers (empty selection → no servers). */
export const renderClaudeMcpConfig = (
  selected: ReadonlyArray<SelectedMcpServer>
): Result.Result<{ readonly mcpServers: Record<string, ClaudeMcpServer> }, McpSelectionError> => {
  const mcpServers: Record<string, ClaudeMcpServer> = {}
  for (const server of selected) {
    const r = toClaudeServer(server)
    if (Result.isFailure(r)) return Result.fail(r.failure)
    mcpServers[server.name] = r.success
  }
  return Result.succeed({ mcpServers })
}

/** Pure: always-strict Claude launch data. */
export const claudeMcpLaunchContribution = (
  selected: ReadonlyArray<SelectedMcpServer>
): Result.Result<ClaudeMcpLaunchContribution, McpSelectionError> => {
  const config = renderClaudeMcpConfig(selected)
  if (Result.isFailure(config)) return Result.fail(config.failure)
  return Result.succeed({
    args: ["--mcp-config", { generated: CLAUDE_MCP_FILE }, "--strict-mcp-config"],
    generated: [{ relative: CLAUDE_MCP_FILE, content: `${JSON.stringify(config.success, null, 2)}\n` }],
    requiredEnv: requiredEnvNames(selected),
    servers: selected.map((server) => server.name),
    limitations: [CLAUDE_STRICT_UNVERIFIED]
  })
}
