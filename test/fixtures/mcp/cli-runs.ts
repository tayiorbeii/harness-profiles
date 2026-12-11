// Real Claude Code / Codex CLI runs for MCP tests. Disposable HOME and config roots are supplied by
// the caller; auth is a fake key with the model endpoint on a closed localhost port, so there is no
// sign-in, no keychain credential and no real model request. Runs stop as soon as MCP startup has
// been observed.
import { Result } from "effect"
import { spawn, spawnSync } from "node:child_process"
import * as path from "node:path"
import { checkExecutable } from "../../../src/launch/invocation.ts"

const located = { claude: Bun.which("claude") ?? undefined, codex: Bun.which("codex") ?? undefined }
// A Windows npm .cmd/.bat shim cannot be spawned without a shell (spawn EINVAL), and hprof never
// launches natives through one, so these runs treat a shim as unusable instead of spawning it.
const usable = (file: string | undefined): string | undefined =>
  file !== undefined && Result.isSuccess(checkExecutable(file, process.platform)) ? file : undefined
const which = (binary: keyof typeof located): string | undefined => usable(located[binary])

/** Why a CLI run is skipped, or undefined when the binary is usable. */
export const cliSkipReason = (binary: keyof typeof located): string | undefined =>
  located[binary] === undefined
    ? `${binary} is not on PATH`
    : usable(located[binary]) === undefined
    ? `${binary} resolves to the Windows shell shim ${path.win32.basename(located[binary])}, which cannot be spawned without a shell; put the real ${binary}.exe first on PATH`
    : undefined
const versionOf = (binary: string): string | undefined => {
  const r = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 20_000 })
  return r.status === 0 ? r.stdout.trim() : undefined
}

export const CLAUDE = which("claude")
export const CODEX = which("codex")
export const claudeVersion = () => (CLAUDE ? versionOf(CLAUDE) : undefined)
export const codexVersion = () => (CODEX ? versionOf(CODEX) : undefined)

export interface CliRun {
  readonly events: Array<any>
  readonly stderr: string
}

const runUntil = (
  binary: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; env: Record<string, string>; done: (event: any) => boolean; graceMs: number; timeoutMs: number }
): Promise<CliRun> =>
  new Promise((resolve) => {
    const child = spawn(binary, [...args], { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], shell: false })
    const events: Array<any> = []
    let stderr = ""
    let buffer = ""
    let stopping = false
    const stop = (delay: number) => {
      if (stopping) return
      stopping = true
      setTimeout(() => child.kill("SIGKILL"), delay)
    }
    const timer = setTimeout(() => stop(0), options.timeoutMs)
    // A spawn failure (ENOENT, EINVAL) becomes a visible stderr line instead of an unhandled error.
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve({ events, stderr: `${stderr}spawn failed: ${error.code ?? error.name}` })
    })
    child.stderr!.on("data", (chunk) => (stderr += chunk))
    child.stdout!.on("data", (chunk) => {
      buffer += chunk
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const line = buffer.slice(0, i).trim()
        buffer = buffer.slice(i + 1)
        if (!line) continue
        try {
          const event = JSON.parse(line)
          events.push(event)
          if (options.done(event)) stop(options.graceMs)
        } catch {
          // non-JSON output line
        }
      }
    })
    child.on("exit", () => {
      clearTimeout(timer)
      resolve({ events, stderr })
    })
  })

/** `claude -p --output-format stream-json`; stops shortly after the `system/init` event (MCP servers + tools). */
export const runClaude = (args: ReadonlyArray<string>, options: { cwd: string; env: Record<string, string> }) =>
  runUntil(CLAUDE!, ["-p", "--output-format", "stream-json", "--verbose", ...args], {
    ...options,
    done: (e) => e.type === "system" && e.subtype === "init",
    graceMs: 1500,
    timeoutMs: 30_000
  })

/** `codex exec --json`; stops shortly after the turn fails against the closed fake provider (MCP startup precedes it). */
export const runCodex = (args: ReadonlyArray<string>, options: { cwd: string; env: Record<string, string> }) =>
  runUntil(CODEX!, ["exec", "--json", "--ephemeral", "--skip-git-repo-check", ...args], {
    ...options,
    done: (e) => e.type === "error" || e.type === "turn.failed",
    graceMs: 1000,
    timeoutMs: 30_000
  })

/** Codex overlays for a synthetic custom provider on a closed port (needed once user config is ignored). */
export const codexFakeProvider = (keyEnv: string): ReadonlyArray<string> => [
  "-c", 'model="fake-model"',
  "-c", 'model_provider="fakeprov"',
  "-c", `model_providers.fakeprov={name="fake", base_url="http://127.0.0.1:9/v1", env_key="${keyEnv}", wire_api="responses"}`
]
