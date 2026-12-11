// Pure Claude/Codex MCP renderers through their public seams (selection from the shared catalog).
import { describe, expect, test } from "bun:test"
import { Result } from "effect"
import { CLAUDE_MCP_FILE, claudeMcpLaunchContribution, renderClaudeMcpConfig } from "../../../src/native/claude/mcp.ts"
import { CODEX_INTERACTIVE_UNSUPPORTED, codexMcpLaunchContribution, renderCodexMcpOverlays, tomlInline, tomlString } from "../../../src/native/codex/mcp.ts"
import { selectMcp, validateMcpSelection } from "../../../src/native/pi/mcp.ts"

const ok = <A>(r: Result.Result<A, any>): A => {
  if (Result.isFailure(r)) throw new Error(`${r.failure.code}: ${r.failure.message}`)
  return r.success
}
const err = (r: Result.Result<unknown, any>): string => {
  if (Result.isSuccess(r)) throw new Error("expected failure")
  return `${r.failure.code}: ${r.failure.message}`
}
const select = (servers: Record<string, unknown>) =>
  ok(selectMcp(ok(validateMcpSelection({ servers, base: Object.keys(servers) })), undefined))

const portable = {
  files: { command: "/usr/bin/node", args: ["/opt/srv.js", "--root", "."], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", LOG_LEVEL: "debug" }, exposure: "direct", timeout: 30 },
  docs: { url: "https://example.test/mcp", headers: { Authorization: "Bearer ${DOCS_TOKEN}", "X-Team": "${TEAM}", "X-Client": "hprof" }, description: "Docs" }
}

describe("Claude", () => {
  test("always-strict contribution with the exact --mcp-config document", () => {
    const c = ok(claudeMcpLaunchContribution(select(portable)))
    expect(c.args).toEqual(["--mcp-config", { generated: CLAUDE_MCP_FILE }, "--strict-mcp-config"])
    expect(JSON.parse(c.generated[0]!.content)).toEqual({
      mcpServers: {
        docs: { type: "http", url: "https://example.test/mcp", headers: { Authorization: "Bearer ${DOCS_TOKEN}", "X-Team": "${TEAM}", "X-Client": "hprof" } },
        files: { type: "stdio", command: "/usr/bin/node", args: ["/opt/srv.js", "--root", "."], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", LOG_LEVEL: "debug" } }
      }
    })
    expect(c.requiredEnv).toEqual(["DOCS_TOKEN", "GITHUB_TOKEN", "TEAM"])
  })

  test("empty selection is still strict with no servers", () => {
    const c = ok(claudeMcpLaunchContribution([]))
    expect(c.args).toEqual(["--mcp-config", { generated: CLAUDE_MCP_FILE }, "--strict-mcp-config"])
    expect(JSON.parse(c.generated[0]!.content)).toEqual({ mcpServers: {} })
  })

  test("Pi $NAME and escapes become Claude ${NAME} text; non-portable fields are refused, never dropped", () => {
    expect(ok(renderClaudeMcpConfig(select({ s: { command: "/x", env: { A: "$A", P: "50$$" } } }))).mcpServers.s).toEqual({
      type: "stdio",
      command: "/x",
      env: { A: "${A}", P: "50$" }
    })
    const cases: Array<[unknown, RegExp]> = [
      [{ command: "/x", exposure: "hidden" }, /hidden exposure cannot be enforced/],
      [{ command: "/x", toolExposure: { "delete_*": "hidden" } }, /hidden exposure cannot be enforced/],
      [{ command: "/x", cwd: "/w" }, /cwd is not supported/],
      [{ url: "https://a.test/mcp", oauth: { clientId: "c" } }, /oauth settings are Pi-specific/],
      [{ url: "https://a.test/mcp", auth: { provider: "github" } }, /auth.provider is Pi-specific/],
      [{ command: "~/bin/srv" }, /~ is expanded by Pi but not by Claude/],
      [{ command: "/x", args: ["${HOME}/a"] }, /args\[0\]: literal \$\{ would be expanded by Claude/],
      [{ command: "/x", env: { V: "$${X}" } }, /env.V: literal \$\{ would be expanded by Claude/],
      [{ url: "https://a.test/mcp", headers: { Authorization: "!echo hi" }, allowCommandValues: true }, /!command values have no Claude MCP equivalent/]
    ]
    for (const [def, expected] of cases) {
      const message = err(claudeMcpLaunchContribution(select({ s: def as Record<string, unknown> })))
      expect(message).toMatch(/^MCP_NOT_PORTABLE: mcp server s: /)
      expect(message).toMatch(expected)
    }
  })
})

describe("Codex", () => {
  test("exec args: --ignore-user-config plus exact TOML inline overlays; interactive unsupported", () => {
    const c = ok(codexMcpLaunchContribution(select(portable)))
    expect(c.exec.args).toEqual([
      "--ignore-user-config",
      "-c",
      'mcp_servers.docs={url = "https://example.test/mcp", bearer_token_env_var = "DOCS_TOKEN", http_headers = {X-Client = "hprof"}, env_http_headers = {X-Team = "TEAM"}}',
      "-c",
      'mcp_servers.files={tool_timeout_sec = 30, command = "/usr/bin/node", args = ["/opt/srv.js", "--root", "."], env = {LOG_LEVEL = "debug"}, env_vars = ["GITHUB_TOKEN"]}'
    ])
    expect(c.interactive).toEqual({ supported: false, reason: CODEX_INTERACTIVE_UNSUPPORTED })
    expect(c.requiredEnv).toEqual(["DOCS_TOKEN", "GITHUB_TOKEN", "TEAM"])
    expect(ok(codexMcpLaunchContribution([])).exec.args).toEqual(["--ignore-user-config"])
  })

  test("TOML encoding is exact (quotes, backslashes, controls, DEL, non-ASCII, quoted keys)", () => {
    expect(tomlString('a"b\\c\n\t\u0001\u007fé😀')).toBe('"a\\"b\\\\c\\n\\t\\u0001\\u007fé😀"')
    expect(tomlString("\ud800")).toBeUndefined()
    expect(tomlInline({ "a.b": "x", ok_key: ["1", "2"], n: 0.5 })).toBe('{"a.b" = "x", ok_key = ["1", "2"], n = 0.5}')
    const [, overlay] = ok(renderCodexMcpOverlays(select({ s: { command: "/x", args: ["it's \"quoted\" \\ and $HOME"] } })))
    expect(overlay).toBe('mcp_servers.s={command = "/x", args = ["it\'s \\"quoted\\" \\\\ and $HOME"]}')
  })

  test("only exactly-representable env/header forms are accepted", () => {
    const cases: Array<[unknown, RegExp]> = [
      [{ command: "/x", env: { TOKEN: "${OTHER}" } }, /env.TOKEN: Codex passes environment variables by name only/],
      [{ command: "/x", env: { URL: "https://${HOST}/x" } }, /by name only/],
      [{ url: "https://a.test/mcp", headers: { "X-A": "pre-${A}" } }, /headers.X-A: Codex supports/],
      [{ url: "https://a.test/mcp", headers: { Authorization: "Token ${A}" } }, /headers.Authorization: Codex supports/],
      [{ command: "/x", cwd: "rel" }, /cwd: Codex needs an absolute path/],
      [{ command: "/x", exposure: "hidden" }, /hidden exposure cannot be enforced/],
      [{ url: "https://a.test/mcp", oauth: { scope: "x" } }, /oauth settings are Pi-specific/],
      [{ command: "~/srv" }, /~ is expanded by Pi but not by Codex/],
      [{ command: "/x", env: { A: "!cmd" }, allowCommandValues: true }, /!command values have no Codex equivalent/]
    ]
    for (const [def, expected] of cases) {
      const message = err(codexMcpLaunchContribution(select({ s: def as Record<string, unknown> })))
      expect(message).toMatch(/^MCP_NOT_PORTABLE: mcp server s: /)
      expect(message).toMatch(expected)
    }
  })

  test("cwd must be absolute on the host platform (Windows drive and UNC paths accepted on win32)", () => {
    const overlay = (cwd: string, platform: NodeJS.Platform) => ok(renderCodexMcpOverlays(select({ s: { command: "/x", cwd } }), platform))[1]
    expect(overlay("C:\\work\\x", "win32")).toBe('mcp_servers.s={command = "/x", cwd = "C:\\\\work\\\\x"}')
    expect(overlay("d:/work", "win32")).toBe('mcp_servers.s={command = "/x", cwd = "d:/work"}')
    expect(overlay("\\\\server\\share\\x", "win32")).toBe('mcp_servers.s={command = "/x", cwd = "\\\\\\\\server\\\\share\\\\x"}')
    expect(overlay("/work", "linux")).toBe('mcp_servers.s={command = "/x", cwd = "/work"}')
    expect(overlay("/work", "darwin")).toBe('mcp_servers.s={command = "/x", cwd = "/work"}')
    const refused: Array<[string, NodeJS.Platform]> = [
      ["rel", "win32"], ["C:rel", "win32"], ["\\work", "win32"], ["/work", "win32"], [".\\x", "win32"],
      ["rel", "linux"], ["C:\\work\\x", "linux"], ["./x", "darwin"]
    ]
    for (const [cwd, platform] of refused) {
      expect(err(codexMcpLaunchContribution(select({ s: { command: "/x", cwd } }), platform))).toMatch(/^MCP_NOT_PORTABLE: mcp server s: cwd: Codex needs an absolute path/)
    }
  })

  test.skipIf(process.platform !== "win32")("Windows host: a drive-absolute cwd renders by default", () => {
    expect(ok(renderCodexMcpOverlays(select({ s: { command: "/x", cwd: "C:\\work\\x" } })))[1]).toContain('cwd = "C:\\\\work\\\\x"')
  })
})
