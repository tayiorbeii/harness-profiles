// Test harness: run the installed Pi 1.4.0 in RPC mode against synthetic dirs, with no model request.
// Observations: get_commands, the `/mcp` status text, a probe-only `/hprof-tools` listing, and the
// marker lines written by fixture-server.mjs.
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const FIXTURE_SERVER = join(import.meta.dir, "fixture-server.mjs")
export const PI_RELEASE = join(homedir(), ".pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent")
const PI_CLI = join(PI_RELEASE, "dist/bundle/cli.js")

const nodeBinary = (): string | undefined => {
  const found = spawnSync("node", ["-e", "process.stdout.write(process.execPath)"], { encoding: "utf8" })
  return found.status === 0 && found.stdout ? found.stdout : undefined
}
export const NODE = nodeBinary()

/** Undefined when the real Pi 1.4.0 can run here; otherwise the reason the native tests skip. */
export const piUnavailableReason = (): string | undefined => {
  if (!NODE) return "node is not on PATH (Pi 1.4.0 runs on Node)"
  if (!existsSync(PI_CLI)) return `Pi 1.4.0 is not installed at ${PI_RELEASE}`
  const version = JSON.parse(readFileSync(join(PI_RELEASE, "package.json"), "utf8")).version
  return version === "1.4.0" ? undefined : `installed Pi is ${version}, not 1.4.0`
}

export const stdioFixture = (marker: string, label: string, ...tools: Array<string>) => ({
  command: NODE!,
  args: [FIXTURE_SERVER, "stdio", marker, label, ...tools]
})

export interface HttpFixture {
  readonly url: string
  readonly stop: () => void
}
export const startHttpFixture = async (
  marker: string,
  label: string,
  portFile: string,
  options: { readonly requireBearer?: string } = {}
): Promise<HttpFixture> => {
  const env = { ...process.env, ...(options.requireBearer === undefined ? {} : { HPROF_FIXTURE_REQUIRE_BEARER: options.requireBearer }) }
  const proc: ChildProcess = spawn(NODE!, [FIXTURE_SERVER, "http", marker, label, portFile], { stdio: "ignore", env })
  for (let i = 0; i < 200 && !(existsSync(portFile) && readFileSync(portFile, "utf8")); i++) await Bun.sleep(25)
  return { url: `http://127.0.0.1:${readFileSync(portFile, "utf8")}/mcp`, stop: () => proc.kill("SIGTERM") }
}

export interface Marker {
  readonly label: string
  readonly event: "spawned" | "request"
  readonly authorization?: string
  readonly path?: string
}
export const readMarkers = (marker: string): Array<Marker> =>
  existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []

/** Probe-only extension reporting MCP tool names (all registered vs active). */
export const writeInspector = (file: string) =>
  writeFileSync(
    file,
    `export default function (pi) { pi.registerCommand("hprof-tools", { description: "probe", handler: async (_a, ctx) => ctx.ui.notify("TOOLS " + JSON.stringify({ active: pi.getActiveTools().filter((n) => n.startsWith("mcp__")), all: pi.getAllTools().map((t) => t.name).filter((n) => n.startsWith("mcp__")) }), "info") }); }\n`
  )

export interface PiRun {
  readonly commands: Array<{ name: string; path: string | undefined }>
  readonly status: string | undefined
  readonly tools: { active: Array<string>; all: Array<string> } | undefined
  readonly notifications: Array<string>
  readonly stderr: string
  /** Exit code when Pi exited by itself before the harness stopped it. */
  readonly exitedEarly: number | null | undefined
}

export const runPiRpc = async (options: {
  /** Script run with node instead of Pi's CLI (e.g. the generated hprof Pi host); args follow it. */
  readonly entry?: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Record<string, string>
}): Promise<PiRun> => {
  const child = spawn(NODE!, [options.entry ?? PI_CLI, "--mode", "rpc", ...options.args], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] })
  const events: Array<any> = []
  let stderr = ""
  let buffer = ""
  let exited: number | null | undefined
  child.once("exit", (code) => (exited = code))
  child.stderr!.on("data", (chunk) => (stderr += chunk))
  child.stdout!.on("data", (chunk) => {
    buffer += chunk
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i).trim()
      buffer = buffer.slice(i + 1)
      if (line) events.push(JSON.parse(line))
    }
  })
  const send = (message: unknown) => child.stdin!.write(`${JSON.stringify(message)}\n`)
  const waitFor = async (predicate: (event: any) => boolean, ms = 15_000) => {
    for (const end = Date.now() + ms; Date.now() < end && exited === undefined; await Bun.sleep(50)) {
      const hit = events.find(predicate)
      if (hit) return hit
    }
    return undefined
  }
  const response = (id: string) => (event: any) => event.type === "response" && event.id === id
  try {
    send({ id: "cmds", type: "get_commands" })
    const cmds = await waitFor(response("cmds"))
    if (exited === undefined) await Bun.sleep(1500) // background connections
    send({ id: "status", type: "prompt", message: "/mcp" })
    await waitFor(response("status"), 8000)
    await Bun.sleep(200)
    send({ id: "tools", type: "prompt", message: "/hprof-tools" })
    await waitFor(response("tools"), 8000)
    await Bun.sleep(200)
    const notifications = events.filter((e) => e.type === "extension_ui_request" && e.method === "notify").map((e) => String(e.message))
    const toolsLine = notifications.find((n) => n.startsWith("TOOLS "))
    return {
      commands: (cmds?.data?.commands ?? []).map((c: any) => ({ name: c.name, path: c.sourceInfo?.path })),
      status: notifications.find((n) => /^No MCP servers configured|^[A-Za-z0-9_-]+: /.test(n)),
      tools: toolsLine ? JSON.parse(toolsLine.slice("TOOLS ".length)) : undefined,
      notifications,
      stderr,
      exitedEarly: exited
    }
  } finally {
    const wasRunning = exited === undefined
    child.stdin!.end()
    child.kill("SIGTERM")
    if (wasRunning) await new Promise((resolve) => (exited !== undefined ? resolve(undefined) : child.once("exit", resolve)))
  }
}
