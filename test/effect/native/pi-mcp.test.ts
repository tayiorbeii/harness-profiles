// Pure MCP selection/render/secret-refusal tests through the public module seam.
import { describe, expect, test } from "bun:test"
import { Result } from "effect"
import {
  DECLARED_EXTENSIONS_TRUSTED,
  parseConfigValue,
  piMcpLaunchContribution,
  renderPiMcpConfig,
  renderPiMcpExtension,
  selectMcp,
  validateMcpProfileSelection,
  validateMcpSelection
} from "../../../src/native/pi/mcp.ts"

const ok = <A>(r: Result.Result<A, any>): A => {
  if (Result.isFailure(r)) throw new Error(`unexpected failure ${r.failure.code}: ${r.failure.message}`)
  return r.success
}
const err = (r: Result.Result<unknown, any>): string => {
  if (Result.isSuccess(r)) throw new Error("expected failure")
  expect(r.failure._tag).toBe("McpSelectionError")
  return `${r.failure.code}: ${r.failure.message}`
}

const catalog = () => ({
  servers: {
    files: { command: "/usr/bin/env", args: ["node", "/opt/srv.js", "--root", "."], cwd: "/work", env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", LOG_LEVEL: "debug" } },
    docs: { url: "https://example.test/mcp", headers: { Authorization: "Bearer ${DOCS_TOKEN}" }, exposure: "deferred" },
    "big-tools": { command: "uvx", args: ["big-tools-mcp"], exposure: "hidden", toolExposure: { search: "direct", "get_*": "codemode-deferred" } },
    fresh: { url: "https://new.test/mcp" }
  },
  base: ["files", "docs"]
})

describe("validateMcpSelection", () => {
  test("accepts reviewed definitions with env references", () => {
    expect(Object.keys(ok(validateMcpSelection(catalog())).servers).sort()).toEqual(["big-tools", "docs", "files", "fresh"])
  })

  test("native name rule and -/_ collision", () => {
    const bad = catalog() as any
    bad.servers["bad name"] = { command: "x" }
    expect(err(validateMcpSelection(bad))).toMatch(/^MCP_INVALID: MCP server name/)
    const clash = catalog() as any
    clash.servers.big_tools = { command: "x" }
    expect(err(validateMcpSelection(clash))).toBe(
      "MCP_NAME_COLLISION: MCP servers big-tools and big_tools collide: Pi treats - and _ as the same name (same tools namespace and OAuth credentials)"
    )
  })

  test("structural native rules", () => {
    const cases: Array<[any, RegExp]> = [
      [{ command: "x", url: "https://a.test/mcp" }, /^MCP_INVALID: MCP server needs either command \(stdio\) or url .* \(at \$\.servers\.s\)$/],
      [{ url: "https://a.test/sse", type: "sse" }, /SSE unsupported\) \(at \$\.servers\.s\.type\)$/],
      [{ command: "x", headers: {} }, /not allowed on stdio servers \(at \$\.servers\.s\.headers\)$/],
      [{ url: "ftp://a.test/mcp" }, /url must be an http or https URL/],
      [{ command: "npx -y server" }, /command is one executable, not a shell string/],
      [{ command: "x", args: "a b" }, /args: expected array of strings \(at \$\.servers\.s\.args\)$/],
      [{ command: "x", exposure: "visible" }, /exposure must be codemode, deferred, direct or hidden/],
      [{ command: "x", timeout: 0 }, /timeout/],
      [{ url: "http://a.test/mcp", auth: { provider: "github" } }, /auth requires an https URL/],
      [{ url: "https://a.test/mcp", oauth: { callbackUrl: "https://evil.test/cb" } }, /oauth.callbackUrl must be an http URI/],
      [{ url: "https://a.test/mcp", oauth: { clientRegistration: "cimd", clientId: "c" } }, /cimd cannot be combined/],
      [{ command: "x", enabled: false }, /^MCP_INVALID: unknown field \(at \$\.servers\.s\.enabled\)$/]
    ]
    for (const [def, expected] of cases) {
      expect(err(validateMcpSelection({ servers: { s: def }, base: [] }))).toMatch(expected)
    }
  })

  test("an absolute command path may contain spaces: POSIX, home, drive-letter and UNC", () => {
    for (const command of [
      "/opt/my tools/server",
      "~/my tools/server",
      "C:\\Program Files\\nodejs\\node.exe",
      "C:/Program Files/nodejs/node.exe",
      "\\\\host\\share dir\\server.exe"
    ]) {
      expect(ok(validateMcpSelection({ servers: { s: { command } }, base: ["s"] })).servers.s!.command).toBe(command)
    }
  })

  test("a command with spaces that is not an absolute path is still a shell string", () => {
    for (const command of ["npx -y server", "node C:\\srv\\index.js", "C:Program Files\\node.exe", "my tools\\server.exe"]) {
      expect(err(validateMcpSelection({ servers: { s: { command } }, base: [] }))).toMatch(/command is one executable, not a shell string/)
    }
  })

  test("base must name defined servers", () => {
    expect(err(validateMcpSelection({ servers: {}, base: ["ghost"] }))).toBe("MCP_UNKNOWN_SERVER: mcp.base names unknown MCP server ghost")
  })
})

describe("secret refusal (no value ever echoed)", () => {
  const secret = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2"
  const cases: Array<[string, any]> = [
    ["env literal under secret name", { command: "x", env: { API_KEY: "plain" } }],
    ["env credential-shaped literal", { command: "x", env: { CONFIG: secret } }],
    ["header literal bearer", { url: "https://a.test/mcp", headers: { Authorization: "Bearer abcdef123456" } }],
    ["header literal under secret header", { url: "https://a.test/mcp", headers: { Cookie: "s=1" } }],
    ["template with literal credential part", { url: "https://a.test/mcp", headers: { "X-Extra": `${secret}\${X}` } }],
    ["oauth clientSecret literal", { url: "https://a.test/mcp", oauth: { clientSecret: "s3cr3t" } }],
    ["args inline secret flag", { command: "x", args: ["--api-key=abc"] }],
    ["args secret flag + value", { command: "x", args: ["--token", "abc"] }],
    ["args credential-shaped", { command: "x", args: [secret] }],
    ["url userinfo", { url: "https://user:pw@a.test/mcp" }],
    ["url query token", { url: "https://a.test/mcp?access_token=abc" }]
  ]
  for (const [label, def] of cases) {
    test(label, () => {
      const message = err(validateMcpSelection({ servers: { s: def }, base: [] }))
      expect(message).toMatch(/^MCP_SECRET_LITERAL: mcp server s: /)
      for (const value of [secret, "plain", "abcdef123456", "s3cr3t", "abc", "pw", "s=1"]) {
        expect(message.includes(value)).toBe(false)
      }
    })
  }

  test("unselected definitions are checked too: the manifest never holds secrets", () => {
    expect(err(validateMcpSelection({ servers: { unused: { command: "x", env: { TOKEN: "t" } } }, base: [] }))).toMatch(
      /^MCP_SECRET_LITERAL/
    )
  })

  test("!command values need explicit per-server opt-in and are passed through unevaluated", () => {
    const def = { url: "https://a.test/mcp", headers: { Authorization: "!echo Bearer $(gh auth token)" } }
    expect(err(validateMcpSelection({ servers: { s: def }, base: [] }))).toMatch(/^MCP_COMMAND_VALUE: mcp server s: headers.Authorization is a native !command value/)
    const allowed = ok(validateMcpSelection({ servers: { s: { ...def, allowCommandValues: true } }, base: ["s"] }))
    const [server] = ok(selectMcp(allowed, undefined))
    expect(server!.config).toEqual({ url: "https://a.test/mcp", headers: { Authorization: "!echo Bearer $(gh auth token)" } })
  })

  test("native value grammar", () => {
    expect(parseConfigValue("Bearer ${A} $B $$C $!D ${not valid}")).toEqual({
      kind: "template",
      envNames: ["A", "B"],
      literal: ["Bearer ", " ", " $C !D ${not valid}"]
    })
    expect(parseConfigValue("!cmd")).toEqual({ kind: "command" })
  })
})

describe("selectMcp", () => {
  const selection = () => ok(validateMcpSelection(catalog()))

  test("base ∪ add − exclude; new definitions never enabled implicitly", () => {
    const names = (profile?: unknown) =>
      ok(selectMcp(selection(), profile === undefined ? undefined : ok(validateMcpProfileSelection(profile)))).map((s) => s.name)
    expect(names()).toEqual(["docs", "files"])
    expect(names({ add: ["big-tools"], exclude: ["docs"] })).toEqual(["big-tools", "files"])
    expect(names({ add: [], exclude: ["docs", "files"] })).toEqual([])
    expect(names().includes("fresh")).toBe(false)
    expect(ok(selectMcp(undefined, undefined))).toEqual([])
  })

  test("unknown add/exclude names fail instead of silently keeping servers", () => {
    expect(err(selectMcp(selection(), { add: ["ghost"], exclude: [] }))).toBe("MCP_UNKNOWN_SERVER: profile mcp.add names unknown MCP server ghost")
    expect(err(selectMcp(selection(), { add: [], exclude: ["fles"] }))).toBe("MCP_UNKNOWN_SERVER: profile mcp.exclude names unknown MCP server fles")
    expect(err(validateMcpProfileSelection({ add: ["a", "a"], exclude: [] }))).toMatch(/duplicate MCP server name/)
  })
})

describe("render", () => {
  const selected = () => ok(selectMcp(ok(validateMcpSelection(catalog())), { add: ["big-tools"], exclude: [] }))

  test("exact native mcpServers shape: literal arrays, aliases resolved, hprof fields dropped", () => {
    expect(renderPiMcpConfig(selected())).toEqual({
      mcpServers: {
        "big-tools": { command: "uvx", args: ["big-tools-mcp"], exposure: "hidden", toolExposure: { search: "direct", "get_*": "codemode" } },
        docs: { url: "https://example.test/mcp", headers: { Authorization: "Bearer ${DOCS_TOKEN}" }, exposure: "deferred" },
        files: { command: "/usr/bin/env", args: ["node", "/opt/srv.js", "--root", "."], cwd: "/work", env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", LOG_LEVEL: "debug" } }
      }
    })
  })

  test("extension module embeds only selected servers and uses public Pi exports", () => {
    const text = renderPiMcpExtension(selected(), { profileId: "dev" })
    expect(text).toContain('import { createMcpExtension, VERSION } from "@earendil-works/pi-coding-agent";')
    expect(text).toContain('"source": "hprof:dev"')
    expect(text).toContain('const EXPECTED_PI_VERSION = "1.4.0";')
    expect(text).not.toContain("fresh")
    expect(text).not.toMatch(/mcp\.json"|readFileSync|process\.env/)
    expect(renderPiMcpExtension(selected(), { profileId: "dev" })).toBe(text)
  })
})

describe("launch contribution", () => {
  const hosting = { agentDir: "/base/agent", auth: "shared" as const }

  test("selected: module + builtins required by exposure; --no-mcp kept; env refs listed", () => {
    const selected = ok(selectMcp(ok(validateMcpSelection(catalog())), { add: ["big-tools"], exclude: [] }))
    const c = piMcpLaunchContribution(selected, { profileId: "dev", generationDir: "/state/dev/gen-1/", hosting, declaredExtensions: 1 })
    expect(c.args).toEqual(["-e", "/state/dev/gen-1/hprof-mcp.mjs", "-e", "builtin:codemode", "-e", "builtin:tool-search"])
    expect(c.module).toBe("/state/dev/gen-1/hprof-mcp.mjs")
    expect(c.extensions).toEqual([{ generated: "hprof-mcp.mjs" }])
    expect(c.builtins).toEqual(["codemode", "tool-search"])
    expect(c.oauthServers).toEqual([])
    expect(c.requiredArgs).toEqual(["--no-extensions", "--no-mcp"])
    expect(c.requiredEnv).toEqual(["DOCS_TOKEN", "GITHUB_TOKEN"])
    expect(c.generated).toEqual([{ relative: "hprof-mcp.mjs", content: renderPiMcpExtension(selected, { profileId: "dev" }) }])
    expect(c.mcpAuth).toEqual({ policy: "shared", store: "/base/agent/mcp-auth.json", refreshLockDir: "/base/agent" })
    expect(c.limitations).toEqual([DECLARED_EXTENSIONS_TRUSTED])
  })

  test("OAuth servers get static, actionable readiness (no store read, no sign-in)", () => {
    const sel = ok(validateMcpSelection({
      servers: {
        oauth: { url: "https://o.test/mcp", exposure: "direct" },
        header: { url: "https://h.test/mcp", headers: { authorization: "Bearer ${H}" } },
        provider: { url: "https://p.test/mcp", auth: { provider: "github" } }
      },
      base: ["oauth", "header", "provider"]
    }))
    const c = piMcpLaunchContribution(ok(selectMcp(sel, undefined)), { profileId: "p", generationDir: "/g", hosting: { agentDir: "/priv", auth: "private" } })
    expect(c.oauthServers).toEqual([{
      name: "oauth",
      url: "https://o.test/mcp",
      readiness: 'MCP server oauth signs in with Pi MCP OAuth (private store /priv/mcp-auth.json); if Pi reports it needs sign-in, run "/mcp login oauth" inside the profile session. hprof never signs in.'
    }])
  })

  test("direct-only selection needs no codemode/tool-search", () => {
    const sel = ok(validateMcpSelection({ servers: { d: { command: "x", exposure: "direct" } }, base: ["d"] }))
    const c = piMcpLaunchContribution(ok(selectMcp(sel, undefined)), { profileId: "p", generationDir: "/g", hosting })
    expect(c.args).toEqual(["-e", "/g/hprof-mcp.mjs"])
  })

  test("empty selection: no module, no extension args, --no-mcp kept; isolated auth path", () => {
    const c = piMcpLaunchContribution([], { profileId: "p", generationDir: "/g", hosting: { agentDir: "/private/p/", auth: "private" } })
    expect(c.generated).toEqual([])
    expect(c.args).toEqual([])
    expect(c.module).toBeUndefined()
    expect(c.extensions).toEqual([])
    expect(c.builtins).toEqual([])
    expect(c.requiredArgs).toEqual(["--no-extensions", "--no-mcp"])
    expect(c.mcpAuth).toEqual({ policy: "private", store: "/private/p/mcp-auth.json", refreshLockDir: "/private/p/" })
  })
})
