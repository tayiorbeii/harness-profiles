// Fake native harnesses and `hprof run` child processes for launch tests.
import * as fs from "node:fs"
import * as path from "node:path"
import type { Fixture } from "../domain/fixture.ts"
import { repo } from "../views/helpers.ts"

export const main = path.join(repo, "src/main.ts")

/** Bind `agent` to `bun <root>/native.mjs` running `body`. */
export const native = (f: Fixture, body: string, agent = "pi") => {
  const script = path.join(f.root, `native-${agent}.mjs`)
  fs.writeFileSync(script, body)
  f.data.targets[agent] = { executable: process.execPath, prefixArgs: [script], env: [] }
  f.save()
  return script
}

/** `hprof ...` with piped stdio; `waitFor` resolves when stdout contains `text`. */
export const start = (args: ReadonlyArray<string>, command: ReadonlyArray<string> = [process.execPath, main]) => {
  const child = Bun.spawn([...command, ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
  let stdout = ""
  let stderr = ""
  const waiters: Array<[string, () => void]> = []
  const pump = async (stream: ReadableStream<Uint8Array>, onText: (text: string) => void) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) onText(decoder.decode(chunk, { stream: true }))
  }
  const stdoutDone = pump(child.stdout, (text) => {
    stdout += text
    for (const [needle, resolve] of waiters.splice(0)) stdout.includes(needle) ? resolve() : waiters.push([needle, resolve])
  })
  const stderrDone = pump(child.stderr, (text) => { stderr += text })
  return {
    child,
    waitFor: (needle: string) => new Promise<void>((resolve) => stdout.includes(needle) ? resolve() : waiters.push([needle, resolve])),
    finished: async () => {
      const status = await child.exited
      await Promise.all([stdoutDone, stderrDone])
      return { status, signal: child.signalCode, stdout, stderr }
    }
  }
}

export const runSync = (args: ReadonlyArray<string>, options: { cwd?: string } = {}) => {
  const r = Bun.spawnSync([process.execPath, main, ...args], { ...(options.cwd ? { cwd: options.cwd } : {}), stdout: "pipe", stderr: "pipe" })
  return { status: r.exitCode, signal: r.signalCode ?? null, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
