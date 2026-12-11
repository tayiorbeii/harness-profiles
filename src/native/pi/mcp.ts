/**
 * Pi 1.4.0 MCP selection: reviewed server definitions, explicit base/profile selection, and the
 * native launch contribution.
 *
 * Route (evidence: docs/implementation/effect-rewrite/mcp-native-evidence.md): the child keeps
 * `--no-extensions --no-mcp` and loads one generated extension module that calls Pi's public
 * `createMcpExtension({ loadConfig })` with ONLY the selected servers. `loadConfig` replaces Pi's
 * reader of `<agentDir>/mcp.json` and the project `.pi/mcp.json`, so neither is consulted. MCP OAuth
 * stays Pi's own `<agentDir>/mcp-auth.json` store and refresh locks.
 *
 * Because that route bypasses Pi's own `validateMcpServerConfig`, this module enforces the native
 * 1.4.0 rules itself, plus hprof rules: no literal secrets in definitions, no `!command` values
 * unless explicitly allowed per server, and no implicit enablement of a new definition.
 *
 * Everything here is pure: nothing reads the environment, resolves references or runs commands.
 */
import { Result, Schema } from "effect"
import { describeIssue } from "../../domain/issues.ts"

export const PI_MCP_NATIVE_VERSION = "1.4.0"

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export const McpCode = Schema.Literals([
  "MCP_INVALID",
  "MCP_NAME_COLLISION",
  "MCP_UNKNOWN_SERVER",
  "MCP_SECRET_LITERAL",
  "MCP_COMMAND_VALUE",
  "MCP_NOT_PORTABLE"
])
/** Expected MCP failure. Messages name servers and fields, never values. */
export class McpSelectionError extends Schema.TaggedError<McpSelectionError>()("McpSelectionError", {
  code: McpCode,
  message: Schema.String
}) {}

const fail = (code: McpSelectionError["code"], message: string) => Result.fail(new McpSelectionError({ code, message }))

// ---------------------------------------------------------------------------------------------
// Schema (manifest fragments)
// ---------------------------------------------------------------------------------------------

const check = <T>(predicate: (value: T) => boolean, message: string) =>
  Schema.makeFilter<T>((value) => predicate(value) || message, { message })

const singleLine = (value: string) => value.trim() !== "" && !/[\x00-\x1f]/.test(value)
const Text = (label: string) =>
  Schema.String.annotate({ message: `${label}: expected nonempty single-line string` }).check(
    check(singleLine, `${label}: expected nonempty single-line string`)
  )

/** Native server-name rule (core/mcp-servers.js:48), bounded for display. */
export const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/
export const McpServerName = Schema.String.annotate({ message: "MCP server name: use letters, digits, _ and -" }).check(
  check((name: string) => MCP_SERVER_NAME.test(name), "MCP server name: use letters, digits, _ and -")
)

/** Native namespace: names equal after `-` -> `_` are the same server and share OAuth credentials. */
export const mcpNamespace = (name: string): string => `mcp__${name.replace(/-/g, "_")}`

export const McpExposure = Schema.Literals(["codemode", "deferred", "direct", "hidden", "codemode-deferred"]).annotate({
  message: "exposure must be codemode, deferred, direct or hidden"
})
export type McpExposure = "codemode" | "deferred" | "direct" | "hidden"

const StringMap = (label: string) =>
  Schema.Record(Schema.String, Schema.String).annotate({ message: `${label}: expected object of strings` })

const common = {
  description: Schema.optionalKey(Text("description")),
  timeout: Schema.optionalKey(
    Schema.Number.annotate({ message: "timeout: expected positive seconds" }).check(
      check((n: number) => Number.isFinite(n) && n > 0, "timeout: expected positive seconds")
    )
  ),
  exposure: Schema.optionalKey(McpExposure),
  toolExposure: Schema.optionalKey(
    Schema.Record(Schema.String, McpExposure).annotate({ message: "toolExposure: expected tool name/pattern to exposure" })
  ),
  /** hprof-only: permit native `!command` values in env/headers/oauth.clientSecret. Never run by hprof. */
  allowCommandValues: Schema.optionalKey(Schema.Boolean.annotate({ message: "allowCommandValues: expected boolean" }))
}

export const McpOAuth = Schema.Struct({
  clientId: Schema.optionalKey(Text("oauth.clientId")),
  clientSecret: Schema.optionalKey(Text("oauth.clientSecret")),
  callbackPort: Schema.optionalKey(
    Schema.Number.annotate({ message: "oauth.callbackPort: expected port number" }).check(
      check((n: number) => Number.isInteger(n) && n >= 1 && n <= 65535, "oauth.callbackPort: expected port number")
    )
  ),
  callbackUrl: Schema.optionalKey(Text("oauth.callbackUrl")),
  scope: Schema.optionalKey(Text("oauth.scope")),
  clientName: Schema.optionalKey(Text("oauth.clientName")),
  clientRegistration: Schema.optionalKey(
    Schema.Literals(["dcr", "cimd"]).annotate({ message: "oauth.clientRegistration must be dcr or cimd" })
  ),
  authServerMetadataUrl: Schema.optionalKey(Text("oauth.authServerMetadataUrl"))
}).annotate({ message: "oauth: expected object" })

const STDIO_ONLY = ["command", "args", "cwd", "env"] as const
const HTTP_ONLY = ["url", "headers", "oauth", "auth"] as const

/**
 * One reviewed server definition, in Pi's own field names. Stdio: `command` (one executable) with
 * literal `args`, `cwd`, `env`; streamable HTTP: `url`, `headers`, `oauth`, `auth`. `enabled` is not
 * accepted: selection is the only enablement.
 */
export const McpServerDefinition = Schema.Struct({
  type: Schema.optionalKey(
    Schema.Literals(["stdio", "http", "streamable-http"]).annotate({ message: "type must be stdio, http or streamable-http (SSE unsupported)" })
  ),
  command: Schema.optionalKey(Text("command")),
  args: Schema.optionalKey(Schema.Array(Schema.String).annotate({ message: "args: expected array of strings" })),
  cwd: Schema.optionalKey(Text("cwd")),
  env: Schema.optionalKey(StringMap("env")),
  url: Schema.optionalKey(Text("url")),
  headers: Schema.optionalKey(StringMap("headers")),
  oauth: Schema.optionalKey(McpOAuth),
  auth: Schema.optionalKey(Schema.Struct({ provider: Text("auth.provider") }).annotate({ message: "auth: expected { provider }" })),
  ...common
}).annotate({ message: "MCP server: expected object" }).check(
  Schema.makeFilter((def) => {
    const stdio = def.command !== undefined
    const http = def.url !== undefined
    if (stdio === http) return "MCP server needs either command (stdio) or url (streamable HTTP), not both"
    if (stdio && def.type !== undefined && def.type !== "stdio") return { path: ["type"], issue: "stdio servers use type stdio" }
    if (http && def.type === "stdio") return { path: ["type"], issue: "http servers use type http or streamable-http" }
    const foreign = (stdio ? HTTP_ONLY : STDIO_ONLY).find((key) => def[key] !== undefined)
    return foreign === undefined ? undefined : { path: [foreign], issue: `not allowed on ${stdio ? "stdio" : "http"} servers` }
  })
)
export type McpServerDefinition = typeof McpServerDefinition.Type

const NameList = (label: string) =>
  Schema.Array(McpServerName).annotate({ message: `${label}: expected array of MCP server names` }).check(
    check((names: ReadonlyArray<string>) => new Set(names).size === names.length, `${label}: duplicate MCP server name`)
  )

/**
 * Top-level manifest fragment (proposed key `mcp`): reviewed server definitions and the base
 * selection. A definition that is in neither `base` nor a profile's `add` is never enabled.
 */
export const McpSelection = Schema.Struct({
  servers: Schema.Record(Schema.String, McpServerDefinition).annotate({ message: "servers: expected object of MCP servers" }),
  base: NameList("base")
}).annotate({ message: "mcp: expected { servers, base }" })
export type McpSelection = typeof McpSelection.Type

/** Per-profile manifest fragment (proposed key `profiles.<id>.mcp`). */
export const McpProfileSelection = Schema.Struct({
  add: NameList("mcp.add"),
  exclude: NameList("mcp.exclude")
}).annotate({ message: "profile mcp: expected { add, exclude }" })
export type McpProfileSelection = typeof McpProfileSelection.Type

// ---------------------------------------------------------------------------------------------
// Native value grammar (core/resolve-config-value.js:21-70) and secret refusal
// ---------------------------------------------------------------------------------------------

export type ConfigValue =
  | { readonly kind: "command" }
  | { readonly kind: "template"; readonly envNames: ReadonlyArray<string>; readonly literal: ReadonlyArray<string> }

export type ConfigValuePart = { readonly literal: string } | { readonly env: string }

/**
 * Ordered parts of a Pi template value (core/resolve-config-value.js:21-70): `${NAME}` and `$NAME`
 * are environment references, `$$`/`$!` are escapes for `$`/`!`. `undefined` for a `!command` value.
 */
export const configValueParts = (value: string): ReadonlyArray<ConfigValuePart> | undefined => {
  if (value.startsWith("!")) return undefined
  const parts: Array<ConfigValuePart> = []
  let text = ""
  const flush = () => {
    if (text) parts.push({ literal: text })
    text = ""
  }
  for (let i = 0; i < value.length;) {
    const dollar = value.indexOf("$", i)
    if (dollar < 0) {
      text += value.slice(i)
      break
    }
    text += value.slice(i, dollar)
    const next = value[dollar + 1]
    if (next === "$" || next === "!") {
      text += next
      i = dollar + 2
      continue
    }
    if (next === "{") {
      const end = value.indexOf("}", dollar + 2)
      const name = end < 0 ? "" : value.slice(dollar + 2, end)
      if (end >= 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        flush()
        parts.push({ env: name })
        i = end + 1
      } else {
        text += end < 0 ? "$" : value.slice(dollar, end + 1)
        i = end < 0 ? dollar + 1 : end + 1
      }
      continue
    }
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(value.slice(dollar + 1))
    if (match) {
      flush()
      parts.push({ env: match[0] })
      i = dollar + 1 + match[0].length
      continue
    }
    text += "$"
    i = dollar + 1
  }
  flush()
  return parts
}

/** Classify a native config value without resolving it. */
export const parseConfigValue = (value: string): ConfigValue => {
  const parts = configValueParts(value)
  if (parts === undefined) return { kind: "command" }
  const envNames = [...new Set(parts.flatMap((p) => ("env" in p ? [p.env] : [])))]
  const literal = parts.flatMap((p) => ("literal" in p ? [p.literal] : []))
  return { kind: "template", envNames, literal }
}

const SECRET_NAME = /(token|secret|passw(?:or)?d|pwd|api[-_]?key|apikey|private[-_]?key|access[-_]?key|credential|cookie|session|authorization)/i
const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|x-api-key|api-key)$/i
const CREDENTIAL_SHAPE = [
  /\b(?:bearer|basic|token)\s+[^\s$]{6,}/i,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bya29\.[A-Za-z0-9_-]{8,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/
]
/** Long opaque run with letters and digits: treated as a credential, not configuration. */
const opaque = (text: string) =>
  /[A-Za-z0-9+/_\-.=]{32,}/.test(text) && /[0-9]/.test(text) && /[A-Za-z]/.test(text) && !/^[a-z0-9.-]+$/.test(text) &&
  !text.includes("/")
export const looksLikeCredential = (text: string): boolean => CREDENTIAL_SHAPE.some((re) => re.test(text)) || opaque(text)

/** Value-safe display of a key (env/header/tool name): shown only when it is a plain identifier. */
const showKey = (key: string) => (/^[A-Za-z0-9_.-]{1,64}$/.test(key) ? key : "*")

type Field = { readonly field: string; readonly key: string; readonly value: string; readonly alwaysSecret?: boolean }

const checkValue = (server: string, def: McpServerDefinition, f: Field): Result.Result<void, McpSelectionError> => {
  const where = `mcp server ${server}: ${f.field}${f.key ? `.${showKey(f.key)}` : ""}`
  const parsed = parseConfigValue(f.value)
  if (parsed.kind === "command") {
    return def.allowCommandValues === true
      ? Result.succeed(undefined)
      : fail(
        "MCP_COMMAND_VALUE",
        `${where} is a native !command value; hprof never runs it, set allowCommandValues: true on this server to pass it to Pi, or use a \${ENV_NAME} reference`
      )
  }
  const literalText = parsed.literal.join("")
  const secretKey = f.alwaysSecret === true || SECRET_NAME.test(f.key) || (f.field === "headers" && SECRET_HEADER.test(f.key))
  if (looksLikeCredential(literalText) || (secretKey && parsed.envNames.length === 0)) {
    return fail(
      "MCP_SECRET_LITERAL",
      `${where} holds a literal secret; reference it as \${ENV_NAME} (resolved by Pi at connect time) or use Pi's MCP OAuth store; hprof does not copy secrets`
    )
  }
  return Result.succeed(undefined)
}

const SECRET_FLAG = /^--?[A-Za-z0-9_.-]*(token|secret|passw(?:or)?d|api[-_]?key|apikey|credential)[A-Za-z0-9_.-]*$/i

const checkArgs = (server: string, args: ReadonlyArray<string>): Result.Result<void, McpSelectionError> => {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    const eq = arg.indexOf("=")
    const flag = eq > 0 ? arg.slice(0, eq) : arg
    const inlineSecret = eq > 0 && SECRET_FLAG.test(flag) && arg.length > eq + 1
    const nextSecret = eq < 0 && SECRET_FLAG.test(arg) && i + 1 < args.length && !args[i + 1]!.startsWith("-")
    if (inlineSecret || nextSecret || looksLikeCredential(arg)) {
      return fail(
        "MCP_SECRET_LITERAL",
        `mcp server ${server}: args[${nextSecret ? i + 1 : i}] holds a literal secret; Pi does not expand references in args, pass it through env with a \${ENV_NAME} reference`
      )
    }
  }
  return Result.succeed(undefined)
}

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"]
const parseUrl = (value: string) => (URL.canParse(value) ? new URL(value) : undefined)
const loopbackHttp = (value: string) => {
  const url = parseUrl(value)
  return url !== undefined && url.protocol === "http:" && LOOPBACK.includes(url.hostname) && url.search === "" && url.hash === ""
}

/** An absolute executable path: POSIX `/`, `~/`, Windows drive-letter `C:\` or `C:/`, or UNC `\\host\`. */
const ABSOLUTE_COMMAND = /^(?:\/|~\/|[A-Za-z]:[\\/]|\\\\)/

/**
 * Native 1.4.0 rules not expressible per field (core/mcp-servers.js:59-203) plus
 * hprof's own rules: no literal secrets, and `command` names one executable. Pi
 * itself only requires a string command and spawns it with `args`; hprof refuses
 * a command with whitespace unless it is an absolute path (which may contain spaces,
 * e.g. `C:\Program Files\nodejs\node.exe`), so a shell string such as `npx -y server`
 * is caught at plan time instead of failing to spawn.
 */
const checkDefinition = (name: string, def: McpServerDefinition): Result.Result<void, McpSelectionError> => {
  const invalid = (rule: string) => fail("MCP_INVALID", `mcp server ${name}: ${rule}`)
  for (const [tool] of Object.entries(def.toolExposure ?? {})) {
    if (!singleLine(tool)) return invalid("toolExposure: tool names must be nonempty single-line strings")
  }
  if (def.command !== undefined) {
    if (/\s/.test(def.command) && !ABSOLUTE_COMMAND.test(def.command)) {
      return invalid("command is one executable, not a shell string; put its arguments in args")
    }
    const args = checkArgs(name, def.args ?? [])
    if (Result.isFailure(args)) return args
    for (const [key, value] of Object.entries(def.env ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return invalid("env: names must be environment variable names")
      const r = checkValue(name, def, { field: "env", key, value })
      if (Result.isFailure(r)) return r
    }
    return Result.succeed(undefined)
  }
  const url = parseUrl(def.url!)
  if (!url || !/^https?:$/.test(url.protocol)) return invalid("url must be an http or https URL")
  if (url.username || url.password) {
    return fail("MCP_SECRET_LITERAL", `mcp server ${name}: url embeds credentials; use headers with a \${ENV_NAME} reference or Pi's MCP OAuth`)
  }
  for (const [key, value] of url.searchParams) {
    if (SECRET_NAME.test(key) || looksLikeCredential(value)) {
      return fail("MCP_SECRET_LITERAL", `mcp server ${name}: url query holds a literal secret; use headers with a \${ENV_NAME} reference or Pi's MCP OAuth`)
    }
  }
  for (const [key, value] of Object.entries(def.headers ?? {})) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) return invalid("headers: invalid header name")
    const r = checkValue(name, def, { field: "headers", key, value })
    if (Result.isFailure(r)) return r
  }
  if (def.auth) {
    if (url.protocol !== "https:" && !LOOPBACK.includes(url.hostname)) {
      return invalid("auth requires an https URL, or http on localhost, 127.0.0.1 or [::1]")
    }
  }
  const oauth = def.oauth
  if (oauth) {
    if (oauth.clientSecret !== undefined) {
      const r = checkValue(name, def, { field: "oauth", key: "clientSecret", value: oauth.clientSecret, alwaysSecret: true })
      if (Result.isFailure(r)) return r
    }
    if (oauth.callbackUrl !== undefined) {
      if (!loopbackHttp(oauth.callbackUrl)) {
        return invalid("oauth.callbackUrl must be an http URI on localhost, 127.0.0.1 or [::1] without query or fragment")
      }
      const port = new URL(oauth.callbackUrl).port
      if (port && oauth.callbackPort !== undefined && Number(port) !== oauth.callbackPort) {
        return invalid("oauth.callbackUrl and oauth.callbackPort name different ports")
      }
    }
    if (oauth.clientRegistration === "cimd") {
      if (oauth.clientId !== undefined || oauth.clientName !== undefined) {
        return invalid("oauth.clientRegistration cimd cannot be combined with oauth.clientId or oauth.clientName")
      }
      const callback = oauth.callbackUrl === undefined ? undefined : new URL(oauth.callbackUrl)
      if (callback && (callback.hostname === "[::1]" || callback.pathname !== "/callback")) {
        return invalid("oauth.clientRegistration cimd requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback")
      }
    }
    if (oauth.authServerMetadataUrl !== undefined) {
      const meta = parseUrl(oauth.authServerMetadataUrl)
      if (!meta || !(meta.protocol === "https:" || (meta.protocol === "http:" && LOOPBACK.includes(meta.hostname)))) {
        return invalid("oauth.authServerMetadataUrl must be https, or http on localhost, 127.0.0.1 or [::1]")
      }
    }
  }
  return Result.succeed(undefined)
}

// ---------------------------------------------------------------------------------------------
// Decode / validate
// ---------------------------------------------------------------------------------------------

const decodeWith = <S extends Schema.Top>(schema: S) => {
  const decode = Schema.decodeUnknownResult(schema as any)
  return (input: unknown): Result.Result<S["Type"], McpSelectionError> =>
    Result.mapError(
      decode(input, { onExcessProperty: "error", errors: "first" }) as Result.Result<S["Type"], any>,
      (error: any) => new McpSelectionError({ code: "MCP_INVALID", message: describeIssue(error.issue) })
    )
}

const decodeSelection = decodeWith(McpSelection)
const decodeProfile = decodeWith(McpProfileSelection)

/**
 * Pure: decode the top-level `mcp` fragment and enforce native name/collision rules, native config
 * rules and secret refusal for EVERY definition (selected or not), so the manifest never holds secrets.
 */
export const validateMcpSelection = (input: unknown): Result.Result<McpSelection, McpSelectionError> => {
  const decoded = decodeSelection(input)
  if (Result.isFailure(decoded)) return decoded
  const selection = decoded.success
  const seen = new Map<string, string>()
  for (const name of Object.keys(selection.servers).sort()) {
    if (!MCP_SERVER_NAME.test(name)) return fail("MCP_INVALID", `MCP server name: use letters, digits, _ and - (at $.servers.*)`)
    const ns = mcpNamespace(name)
    const other = seen.get(ns)
    if (other !== undefined) {
      return fail("MCP_NAME_COLLISION", `MCP servers ${other} and ${name} collide: Pi treats - and _ as the same name (same tools namespace and OAuth credentials)`)
    }
    seen.set(ns, name)
    const r = checkDefinition(name, selection.servers[name]!)
    if (Result.isFailure(r)) return Result.fail(r.failure)
  }
  for (const name of selection.base) {
    if (!Object.hasOwn(selection.servers, name)) return fail("MCP_UNKNOWN_SERVER", `mcp.base names unknown MCP server ${name}`)
  }
  return Result.succeed(selection)
}

/** Pure: decode a profile's `mcp` fragment. */
export const validateMcpProfileSelection = (input: unknown): Result.Result<McpProfileSelection, McpSelectionError> =>
  decodeProfile(input)

// ---------------------------------------------------------------------------------------------
// Selection and native rendering
// ---------------------------------------------------------------------------------------------

/** Exact native `mcpServers` entry (Pi 1.4.0 shape), literal arrays, aliases resolved. */
export type PiMcpServerConfig = Record<string, unknown>

export interface SelectedMcpServer {
  readonly name: string
  readonly config: PiMcpServerConfig
}

const resolveExposure = (value: string): McpExposure => (value === "codemode-deferred" ? "codemode" : value as McpExposure)

/** Pure: the native config Pi receives for one definition. Drops hprof-only fields; never resolves values. */
export const toPiServerConfig = (def: McpServerDefinition): PiMcpServerConfig => {
  const { allowCommandValues: _hprofOnly, exposure, toolExposure, ...rest } = def as McpServerDefinition & {
    allowCommandValues?: boolean
  }
  const out: Record<string, unknown> = structuredClone(rest) as Record<string, unknown>
  if (exposure !== undefined) out.exposure = resolveExposure(exposure)
  if (toolExposure !== undefined) {
    out.toolExposure = Object.fromEntries(Object.entries(toolExposure).map(([tool, e]) => [tool, resolveExposure(e)]))
  }
  return out
}

/**
 * Pure: `base ∪ profile.add − profile.exclude`, sorted. Every name in add/exclude must be a defined
 * server (a typo in `exclude` must not silently keep a server enabled). Definitions outside the
 * selection are never returned, so acquiring a new definition never enables it.
 */
export const selectMcp = (
  selection: McpSelection | undefined,
  profile: McpProfileSelection | undefined
): Result.Result<ReadonlyArray<SelectedMcpServer>, McpSelectionError> => {
  const servers = selection?.servers ?? {}
  const add = profile?.add ?? []
  const exclude = profile?.exclude ?? []
  for (const [label, names] of [["mcp.add", add], ["mcp.exclude", exclude]] as const) {
    for (const name of names) {
      if (!Object.hasOwn(servers, name)) return fail("MCP_UNKNOWN_SERVER", `profile ${label} names unknown MCP server ${name}`)
    }
  }
  const names = [...new Set([...(selection?.base ?? []), ...add])].filter((name) => !exclude.includes(name)).sort()
  return Result.succeed(names.map((name) => ({ name, config: toPiServerConfig(servers[name]!) })))
}

/** Pure: exact native `mcp.json` document for the selected servers (display/diff; Pi never reads it). */
export const renderPiMcpConfig = (selected: ReadonlyArray<SelectedMcpServer>): { mcpServers: Record<string, PiMcpServerConfig> } => ({
  mcpServers: Object.fromEntries(selected.map((server) => [server.name, server.config]))
})

const exposuresOf = (config: PiMcpServerConfig): Set<McpExposure> =>
  new Set([
    (config.exposure as McpExposure | undefined) ?? "codemode",
    ...Object.values((config.toolExposure as Record<string, McpExposure> | undefined) ?? {})
  ])

/** Env names the child must provide for `${NAME}`/`$NAME` references in selected definitions. */
export const requiredEnvNames = (selected: ReadonlyArray<SelectedMcpServer>): ReadonlyArray<string> => {
  const names = new Set<string>()
  for (const { config } of selected) {
    const values = [
      ...Object.values((config.env as Record<string, string> | undefined) ?? {}),
      ...Object.values((config.headers as Record<string, string> | undefined) ?? {}),
      ...((config.oauth as { clientSecret?: string } | undefined)?.clientSecret === undefined
        ? []
        : [(config.oauth as { clientSecret: string }).clientSecret])
    ]
    for (const value of values) {
      const parsed = parseConfigValue(value)
      if (parsed.kind === "template") for (const name of parsed.envNames) names.add(name)
    }
  }
  return [...names].sort()
}

export interface RenderOptions {
  /** Shown by `/mcp` as the servers' source. */
  readonly profileId: string
  /** Pi version the module was verified on; on another version it loads anyway and writes one stderr warning. */
  readonly expectedPiVersion?: string
  /** Optional private `mcp.log`; default is Pi's `<agentDir>/mcp.log`. */
  readonly logPath?: string
  /**
   * `caller` (T3 adapter session host only): stdio servers are spawned in the caller-owned process
   * group instead of Pi's own new group, through the public `createTransport` option. Needs the
   * session host's caller-group lifetime; see {@link callerGroupMcpRefusal} for what it refuses.
   */
  readonly processGroup?: "caller"
}

const valueEntries = (config: PiMcpServerConfig, field: "env" | "headers") =>
  Object.entries((config[field] as Record<string, string> | undefined) ?? {})

/**
 * Pure: why a selection cannot be hosted with `processGroup: "caller"`, or undefined. The caller-group
 * transport resolves `${ENV}` templates itself (Pi's resolver is not public); native `!command`
 * values (opt-in `allowCommandValues`) are therefore refused rather than run another way.
 */
export const callerGroupMcpRefusal = (selected: ReadonlyArray<SelectedMcpServer>): string | undefined => {
  for (const { name, config } of selected) {
    for (const field of ["env", "headers"] as const) {
      for (const [key, value] of valueEntries(config, field)) {
        if (configValueParts(value) === undefined) {
          return `MCP server ${name}: ${field} ${/^[A-Za-z0-9_-]+$/.test(key) ? key : "(withheld)"} is a native !command value, which the T3 caller-group MCP transport does not run; use a \${ENV_NAME} reference`
        }
      }
    }
  }
  return undefined
}

/** Generated JS: Pi's stdio transport semantics, spawned in the caller-owned group (no detached). */
const CALLER_GROUP_MCP = String.raw`
const LIFETIME = globalThis[Symbol.for("hprof.callerGroupLifetime")];
const PI_MCP = globalThis[Symbol.for("hprof.piMcp")];
if (!LIFETIME || !PI_MCP) throw new Error("hprof caller-group MCP hosting needs the T3 session host (caller-group lifetime and Pi's pi-mcp)");
const STDIN_CLOSE_GRACE_MS = 500;
const CLOSE_TIMEOUT_MS = 2000;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const expandHome = (v) => (v === "~" ? homedir() : v.startsWith("~/") ? join(homedir(), v.slice(2)) : v);
const resolveParts = (parts, where) => {
  let out = "";
  for (const part of parts) {
    if ("literal" in part) { out += part.literal; continue; }
    const value = process.env[part.env] || undefined;
    if (value === undefined) throw new Error(where + " references " + part.env + ", which is not set");
    out += value;
  }
  return out;
};
const resolveMap = (map, where) => (map === undefined ? undefined : Object.fromEntries(Object.entries(map).map(([k, parts]) => [k, resolveParts(parts, where + " " + k)])));

class CallerGroupStdioTransport {
  constructor(options) { this.options = options; this.l = { message: new Set(), error: new Set(), close: new Set() }; this.out = Buffer.alloc(0); this.err = Buffer.alloc(0); this.closed = false; this.closeEmitted = false; this.started = false; }
  get pid() { return this.child?.pid; }
  get stderr() { return this.err.toString("utf8"); }
  onMessage(fn) { this.l.message.add(fn); return () => this.l.message.delete(fn); }
  onError(fn) { this.l.error.add(fn); return () => this.l.error.delete(fn); }
  onClose(fn) { this.l.close.add(fn); return () => this.l.close.delete(fn); }
  emitError(e) { const error = e instanceof Error ? e : new Error(String(e)); for (const fn of this.l.error) fn(error); }
  emitClose() { if (this.closeEmitted) return; this.closeEmitted = true; for (const fn of this.l.close) fn(); }
  async start() {
    if (this.started) throw new Error("MCP stdio transport already started");
    if (this.closed) throw new PI_MCP.McpConnectionClosedError();
    this.started = true;
    // No detached: the server and its children stay in the caller-owned process group.
    const child = spawn(this.options.command, this.options.args, { cwd: this.options.cwd, env: this.options.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    child.stdout.on("data", (chunk) => this.handleStdout(chunk));
    child.stdout.on("error", (e) => this.emitError(e));
    child.stdin.on("error", (e) => { if (!this.closed) this.emitError(e); });
    child.stderr.on("data", (chunk) => { this.err = Buffer.concat([this.err, chunk]); if (this.err.length > MAX_STDERR_BYTES) this.err = this.err.subarray(-MAX_STDERR_BYTES); });
    child.stderr.on("error", (e) => this.emitError(e));
    child.on("close", () => {
      this.child = undefined;
      if (this.out.toString("utf8").trim()) this.emitError(new Error("MCP stdio server closed with an incomplete JSON-RPC message"));
      this.out = Buffer.alloc(0);
      this.emitClose();
    });
    await new Promise((resolve, reject) => {
      const onSpawn = () => { child.off("error", onError); resolve(); };
      const onError = (e) => { child.off("spawn", onSpawn); reject(e); };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });
    // Creation identity of the server: only this incarnation (and its tree) is ever signalled.
    this.root = LIFETIME.identify(child.pid);
    child.on("error", (e) => { if (!this.closed) this.emitError(e); });
  }
  async send(message) {
    const stdin = this.child?.stdin;
    if (!this.started || this.closed || !stdin?.writable) throw new PI_MCP.McpConnectionClosedError();
    await new Promise((resolve, reject) => stdin.write(JSON.stringify(message) + "\n", (e) => (e ? reject(e) : resolve())));
  }
  /** Pi's shutdown: close stdin, then TERM, then KILL, each only to this server's in-group tree. */
  async close() {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    if (!child) { this.emitClose(); return; }
    if (child.exitCode !== null || child.signalCode !== null) { child.stdin?.end(); return; }
    const root = this.root;
    // Identity records of the server's current tree, so reparented members stay stoppable (and recycled pids never are).
    const known = LIFETIME.killTree(root, 0);
    await new Promise((resolve) => {
      const timers = [];
      child.once("close", () => {
        for (const t of timers) clearTimeout(t);
        // Children that ignored stdin closing would otherwise outlive the server.
        LIFETIME.killTree(root, "SIGTERM", known);
        resolve();
      });
      timers.push(setTimeout(() => LIFETIME.killTree(root, "SIGTERM", known), STDIN_CLOSE_GRACE_MS));
      timers.push(setTimeout(() => LIFETIME.killTree(root, "SIGKILL", known), STDIN_CLOSE_GRACE_MS + CLOSE_TIMEOUT_MS));
      child.stdin?.end();
    });
  }
  handleStdout(chunk) {
    this.out = Buffer.concat([this.out, chunk]);
    for (;;) {
      const newline = this.out.indexOf(0x0a);
      if (newline < 0) { if (this.out.length > MAX_MESSAGE_BYTES) { this.out = Buffer.alloc(0); this.emitError(new Error("MCP stdio message exceeds " + MAX_MESSAGE_BYTES + " bytes")); } return; }
      const line = this.out.subarray(0, newline);
      this.out = this.out.subarray(newline + 1);
      if (line.length > MAX_MESSAGE_BYTES) { this.emitError(new Error("MCP stdio message exceeds " + MAX_MESSAGE_BYTES + " bytes")); continue; }
      const text = line.toString("utf8").replace(/\r$/, "");
      if (!text.trim()) continue;
      let message;
      try { message = PI_MCP.parseJsonRpcMessage(JSON.parse(text)); } catch (e) { this.emitError(e); continue; }
      for (const fn of this.l.message) fn(message);
    }
  }
}

const createTransport = (entry, cwd, authProvider) => {
  const spec = RESOLVE[entry.name];
  if (!spec) throw new Error("MCP server " + entry.name + " is not in the hprof selection");
  const where = "MCP server \"" + entry.name + "\"";
  if ("url" in entry.config) return new PI_MCP.StreamableHttpTransport({ url: entry.config.url, headers: resolveMap(spec.headers, where + " header"), authProvider });
  return new CallerGroupStdioTransport({
    command: expandHome(entry.config.command),
    args: (entry.config.args ?? []).map(expandHome),
    cwd: resolve(cwd, expandHome(entry.config.cwd ?? ".")),
    env: { ...process.env, ...(resolveMap(spec.env, where + " env") ?? {}) },
  });
};
`

/**
 * Pure: text of the generated extension module. Data is a literal JSON array; the module uses only
 * public exports of the running Pi (`createMcpExtension`, `VERSION`) and makes `/mcp` edits fail
 * instead of writing to a native config file.
 */
export const renderPiMcpExtension = (selected: ReadonlyArray<SelectedMcpServer>, options: RenderOptions): string => {
  const entries = selected.map((server) => ({ name: server.name, config: server.config, source: `hprof:${options.profileId}`, scope: "global" }))
  const expected = options.expectedPiVersion ?? PI_MCP_NATIVE_VERSION
  const caller = options.processGroup === "caller"
  const parts = (config: PiMcpServerConfig, field: "env" | "headers") =>
    config[field] === undefined ? undefined : Object.fromEntries(valueEntries(config, field).map(([k, v]) => [k, configValueParts(v) ?? []]))
  const resolveSpec = Object.fromEntries(selected.map(({ name, config }) => [name, { env: parts(config, "env"), headers: parts(config, "headers") }]))
  return [
    "// Generated by hprof. Do not edit: change the profile manifest and re-apply.",
    "// Selected MCP servers only; Pi's mcp.json/.pi/mcp.json readers are replaced by loadConfig.",
    'import { createMcpExtension, VERSION } from "@earendil-works/pi-coding-agent";',
    ...(caller
      ? [
        'import { spawn } from "node:child_process";',
        'import { homedir } from "node:os";',
        'import { join, resolve } from "node:path";',
        `const RESOLVE = ${JSON.stringify(resolveSpec)};`,
        CALLER_GROUP_MCP
      ]
      : []),
    "",
    `const EXPECTED_PI_VERSION = ${JSON.stringify(expected)};`,
    `const SERVERS = ${JSON.stringify(entries, null, 2)};`,
    "",
    "if (VERSION !== EXPECTED_PI_VERSION) {",
    "  process.stderr.write(`hprof: MCP selection was verified for Pi ${EXPECTED_PI_VERSION}, not ${VERSION}; loading it anyway\\n`);",
    "}",
    "",
    "export default createMcpExtension({",
    "  loadConfig: () => ({ servers: structuredClone(SERVERS), errors: [] }),",
    ...(caller ? ["  createTransport,"] : []),
    '  updateConfig: () => { throw new Error("MCP selection is managed by hprof; edit the profile manifest"); },',
    ...(options.logPath === undefined ? [] : [`  logPath: ${JSON.stringify(options.logPath)},`]),
    "});",
    ""
  ].join("\n")
}

// ---------------------------------------------------------------------------------------------
// Launch contribution
// ---------------------------------------------------------------------------------------------

/**
 * MCP OAuth policy, decided by the hosting route. `shared`: the child's agent dir is the canonical
 * base (experimental base-agent-dir route), so Pi uses the base `mcp-auth.json` and its refresh locks
 * exactly as ordinary sessions do. `private`: a private agent dir with its own store (isolated
 * profiles and the SDK host, which has no public way to point MCP OAuth elsewhere:
 * `McpOAuthCredentialStore` is not a root export, extensions/mcp/index.d.ts:39, oauth.js:87-89).
 * Symlinking `mcp-auth.json` is not offered: per-alias storage locks and per-agent-dir refresh locks
 * lose updates (mcp-native-evidence.md).
 */
export type McpAuthPolicy = "shared" | "private"

export interface PiMcpHosting {
  /** Value the launch module sets as PI_CODING_AGENT_DIR. */
  readonly agentDir: string
  readonly auth: McpAuthPolicy
}

export const PI_MCP_MODULE = "hprof-mcp.mjs"

/** Data the launch module consumes. `--no-extensions`/`--no-mcp` stay in the curated base args. */
export interface PiMcpOAuthServer {
  readonly name: string
  readonly url: string
  /** Actionable, value-free readiness text. hprof never signs in or reads the store. */
  readonly readiness: string
}

export interface PiMcpLaunchContribution {
  /** Extra CLI args, appended after the curated base args. Empty when nothing is selected. */
  readonly args: ReadonlyArray<string>
  /** Absolute module path (CLI `-e`); undefined when nothing is selected. */
  readonly module: string | undefined
  /** SDK host (hprof-pi-host.json `extensions`): generation-relative module to load via `additionalExtensionPaths`. */
  readonly extensions: ReadonlyArray<{ readonly generated: string }>
  /** Pi builtins the selected exposures need (CLI `-e builtin:<name>`, SDK `create<Name>Extension()`). */
  readonly builtins: ReadonlyArray<"codemode" | "tool-search">
  /** Files for the replaceable generation (relative to it). Empty when nothing is selected. */
  readonly generated: ReadonlyArray<{ readonly relative: string; readonly content: string }>
  readonly limitations: ReadonlyArray<string>
  /** Base args this contribution relies on; the launch must contain all of them. */
  readonly requiredArgs: ReadonlyArray<string>
  /** Env names referenced by selected definitions; the launch must pass them through (or report them missing). */
  readonly requiredEnv: ReadonlyArray<string>
  readonly servers: ReadonlyArray<string>
  readonly mcpAuth: { readonly policy: McpAuthPolicy; readonly store: string; readonly refreshLockDir: string }
  /** Selected HTTP servers that authenticate with Pi's MCP OAuth (no Authorization header, no auth.provider). */
  readonly oauthServers: ReadonlyArray<PiMcpOAuthServer>
}

export const DECLARED_EXTENSIONS_TRUSTED =
  "declared extensions are trusted: an extension the profile declares can replace /mcp or register extra MCP servers outside this selection"

const joinPath = (dir: string, file: string) => `${dir.replace(/[\\/]+$/, "")}/${file}`

/** Pure: launch data for the selected servers. No I/O, no environment or reference resolution. */
export const piMcpLaunchContribution = (
  selected: ReadonlyArray<SelectedMcpServer>,
  options: RenderOptions & {
    /** Absolute directory of the replaceable generation the module is written into. */
    readonly generationDir: string
    readonly hosting: PiMcpHosting
    readonly declaredExtensions?: number
  }
): PiMcpLaunchContribution => {
  const exposures = new Set(selected.flatMap(({ config }) => [...exposuresOf(config)]))
  const builtins = [
    ...(exposures.has("codemode") ? ["codemode" as const] : []),
    ...(exposures.has("deferred") ? ["tool-search" as const] : [])
  ]
  const empty = selected.length === 0
  const module = empty ? undefined : joinPath(options.generationDir, PI_MCP_MODULE)
  const store = joinPath(options.hosting.agentDir, "mcp-auth.json")
  return {
    args: module === undefined ? [] : ["-e", module, ...builtins.flatMap((name) => ["-e", `builtin:${name}`])],
    module,
    extensions: empty ? [] : [{ generated: PI_MCP_MODULE }],
    builtins: empty ? [] : builtins,
    generated: empty ? [] : [{ relative: PI_MCP_MODULE, content: renderPiMcpExtension(selected, options) }],
    limitations: (options.declaredExtensions ?? 0) > 0 ? [DECLARED_EXTENSIONS_TRUSTED] : [],
    requiredArgs: ["--no-extensions", "--no-mcp"],
    requiredEnv: requiredEnvNames(selected),
    servers: selected.map((server) => server.name),
    mcpAuth: { policy: options.hosting.auth, store, refreshLockDir: options.hosting.agentDir },
    oauthServers: selected.filter(({ config }) => usesOAuth(config)).map(({ name, config }) => ({
      name,
      url: config.url as string,
      readiness:
        `MCP server ${name} signs in with Pi MCP OAuth (${options.hosting.auth} store ${store}); ` +
        `if Pi reports it needs sign-in, run "/mcp login ${name}" inside the profile session. hprof never signs in.`
    }))
  }
}

/** Pi's rule (extensions/mcp/runtime.js:36-41): HTTP without `auth` or an Authorization header uses OAuth. */
const usesOAuth = (config: PiMcpServerConfig): boolean =>
  typeof config.url === "string" && config.auth === undefined &&
  !Object.keys((config.headers as Record<string, string> | undefined) ?? {}).some((h) => h.toLowerCase() === "authorization")
