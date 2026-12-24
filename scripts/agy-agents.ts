#!/usr/bin/env bun
// Export profile skills as native Antigravity custom agents, without changing native defaults.
import { createHash, randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir, hostname } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { stringify } from "yaml"
import { BunServices } from "@effect/platform-bun"
import { Effect, Option } from "effect"
import { selectBindings } from "../src/cli/bindings.ts"
import { SelectedBindings } from "../src/domain/bindings.ts"
import { checkHookCommands, selectHooks, type SelectedNativeHook } from "../src/domain/hooks.ts"
import { loadManifest } from "../src/domain/manifest.ts"
import { agyHookFile, agyHookSpec, ownsAgyHookFile } from "../src/native/antigravity/hooks.ts"
import { renderT3AgyShim } from "../src/integrations/t3/agy.ts"

type Profile = { purpose: string; mcp?: { add?: string[]; exclude?: string[] } }
type Selected = { path: string }
/**
 * Antigravity gives an agent without `tools` only a small read-only default set (no shell, edit or
 * write). This is the list agy's own migration guide writes for an agent with all tools. Every name
 * must be in agy's tool registry: one unknown name stops the agent from starting.
 */
const AGY_TOOLS = ["read_file", "edit_file", "write_file", "run_command", "manage_task", "search_web"] as const
const digest = (text: string) => createHash("sha256").update(text).digest("hex")
const present = (file: string) => {
  try { lstatSync(file); return true } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false
    throw e
  }
}
const owned = (text: string) => {
  const marker = /\n(?:<!-- |# )hprof-agy v1 sha256:([a-f0-9]{64})(?: -->)?\n$/.exec(text)
  return marker !== null && digest(text.slice(0, marker.index)) === marker[1]
}

/** Selected hooks per profile, read with local bindings applied because portable manifests omit executable paths. */
const profileHooks = (manifest: string, names: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const { data } = yield* loadManifest(manifest)
    const selected = new Map<string, ReadonlyArray<SelectedNativeHook>>()
    for (const name of names) selected.set(name, yield* checkHookCommands(selectHooks(data.hooks, data.profiles[name]?.hooks, "antigravity")))
    return selected
  }).pipe(
    Effect.provideService(SelectedBindings, selectBindings(Option.none(), process.env, hostname(), process.cwd())),
    Effect.provide(BunServices.layer),
    Effect.runPromise
  )

async function main() {
  const { values } = parseArgs({ options: {
    all: { type: "boolean", default: false },
    profile: { type: "string", multiple: true, default: [] },
    manifest: { type: "string" },
    "agents-dir": { type: "string" },
    "hooks-dir": { type: "string" },
    "t3-bin-dir": { type: "string" },
    "agy-bin": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    help: { type: "boolean", default: false }
  } })
  if (values.help) {
    console.log("usage: bun scripts/agy-agents.ts (--all | --profile <name>...) [--dry-run] [--manifest <file>] [--agents-dir <dir>] [--hooks-dir <dir>] [--t3-bin-dir <dir> [--agy-bin <file>]]")
    return
  }
  if (values.all === (values.profile.length > 0)) throw new Error("select --all or --profile <name>, not both")
  const registration = resolve(process.env.HPROF_CONFIG ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "hprof", "default.json"))
  const manifest = resolve(values.manifest ?? JSON.parse(readFileSync(registration, "utf8")).manifest)
  const data = JSON.parse(readFileSync(manifest, "utf8")) as {
    profiles: Record<string, Profile>; hooks?: { definitions?: Record<string, { agent?: string }> }; mcp?: { base?: string[] }
  }
  const names = values.all ? Object.keys(data.profiles) : [...new Set(values.profile)]
  const agentsDir = resolve(values["agents-dir"] ?? join(homedir(), ".gemini", "config", "agents"))
  const t3BinDir = values["t3-bin-dir"] ? resolve(values["t3-bin-dir"]) : undefined
  const agy = values["agy-bin"] ? Bun.which(resolve(values["agy-bin"])) : Bun.which("agy")
  if (t3BinDir && (!agy || process.platform === "win32")) throw new Error("T3 shims require an installed agy and a POSIX host")
  const hooksDir = resolve(values["hooks-dir"] ?? join(dirname(agentsDir), "hprof-hooks"))
  const hooked = Object.values(data.hooks?.definitions ?? {}).some(hook => hook.agent === "antigravity")
    ? await profileHooks(manifest, names)
    : new Map<string, ReadonlyArray<SelectedNativeHook>>()
  const plans = names.flatMap(name => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) throw new Error("profile name is not a native agent filename")
    if (!Object.hasOwn(data.profiles, name)) throw new Error(`unknown profile: ${name}`)
    const profile = data.profiles[name]!
    const excluded = new Set(profile.mcp?.exclude ?? [])
    if ([...(data.mcp?.base ?? []), ...(profile.mcp?.add ?? [])].some(id => !excluded.has(id))) {
      throw new Error(`${name}: MCP selection cannot be exported by this skills-only bridge`)
    }
    const command = process.env.HPROF_BIN
      ? [process.env.HPROF_BIN]
      : [process.execPath, resolve(import.meta.dir, "../src/main.ts")]
    const r = Bun.spawnSync([...command, "resolve", manifest, name, "--json"], { stdout: "pipe", stderr: "pipe" })
    if (r.exitCode !== 0) throw new Error(`${name}: hprof resolve failed; run it directly for diagnostics`)
    const hooks = hooked.get(name) ?? []
    const spec = agyHookSpec(hooks)
    if (spec._tag === "Failure") throw new Error(`${name}: ${spec.failure.message}`)
    const hookDir = hooks.length > 0 ? join(hooksDir, name) : undefined
    const hookFile = join(hooksDir, name, ".agents", "hooks.json")
    const skills = (JSON.parse(r.stdout.toString()) as { selected: Selected[] }).selected.map(s => s.path)
    const metadata = stringify({ name, description: profile.purpose, mainAgent: true, subagent: false, tools: [...AGY_TOOLS], skills })
    const body = `---\n${metadata}---\n\n# System Prompt\n\n${profile.purpose}\n\nUse the configured profile skills when relevant. Resolve skill-relative references from each canonical skill directory.\n`
    const content = `${body}\n<!-- hprof-agy v1 sha256:${digest(body)} -->\n`
    const file = join(agentsDir, `${name}.md`)
    if (present(join(agentsDir, name))) throw new Error(`${name}: a native folder agent already exists`)
    const quoted = (word: string) => /^[A-Za-z0-9_\/.:@%+=-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`
    const artifacts = [{ file, content, mode: 0o600, owned, hint: `${skills.length} skills; agy --agent ${name}${hookDir === undefined ? "" : ` --add-dir ${quoted(hookDir)}`}` }]
    // Without grants, only an earlier export is emptied so that a kept --add-dir stops running its hooks.
    if (hookDir !== undefined || present(hookFile)) {
      artifacts.push({ file: hookFile, content: agyHookFile(name, spec.success), mode: 0o600, owned: text => ownsAgyHookFile(name, text), hint: `hooks: ${hooks.map(hook => hook.id).join(", ") || "none"}` })
    }
    if (t3BinDir) {
      const shim = renderT3AgyShim(agy!, name, file, hookDir)
      artifacts.push({ file: join(t3BinDir, name, "agy"), content: `${shim}\n# hprof-agy v1 sha256:${digest(shim)}\n`, mode: 0o700, owned, hint: `T3 Antigravity binary path (hprof ${name} (agy))` })
    }
    return artifacts.map(artifact => {
      let before: string | undefined
      if (present(artifact.file)) {
        if (!lstatSync(artifact.file).isFile()) throw new Error(`${name}: export is not a regular file`)
        before = readFileSync(artifact.file, "utf8")
        if (!artifact.owned(before)) throw new Error(`${name}: refusing to overwrite an unowned or modified export`)
      }
      return { ...artifact, name, before }
    })
  })
  // Preflight every profile before writing any agent. Atomic single-file replacement needs no sidecar ledger.
  for (const plan of plans) {
    const changed = plan.before !== plan.content
    if (changed && !values["dry-run"]) {
      mkdirSync(dirname(plan.file), { recursive: true })
      const temporary = `${plan.file}.hprof-${randomUUID()}.tmp`
      writeFileSync(temporary, plan.content, { flag: "wx", mode: plan.mode })
      try {
        renameSync(temporary, plan.file)
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary)
      }
    }
    console.log(`${plan.name}: ${changed ? values["dry-run"] ? "would write" : "wrote" : "unchanged"} ${plan.file}; ${plan.hint}`)
  }
  console.log("Native agents: ambient skills/plugins remain available; models, permissions, sign-in and MCP defaults stay native. No session started.")
}

try { await main() } catch (e) {
  console.error(`agy-agents: ${e instanceof Error ? e.message : "export failed"}`)
  process.exitCode = 1
}
