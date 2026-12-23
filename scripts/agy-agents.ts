#!/usr/bin/env bun
// Export profile skills as native Antigravity custom agents, without changing native defaults.
import { createHash, randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { stringify } from "yaml"
import { AGY_HOOK_REFUSAL, selectHooks, type HookCatalog, type HookSelection } from "../src/domain/hooks.ts"
import { renderT3AgyShim } from "../src/integrations/t3/agy.ts"

type Profile = { purpose: string; hooks?: HookSelection; mcp?: { add?: string[]; exclude?: string[] } }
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

function main() {
  const { values } = parseArgs({ options: {
    all: { type: "boolean", default: false },
    profile: { type: "string", multiple: true, default: [] },
    manifest: { type: "string" },
    "agents-dir": { type: "string" },
    "t3-bin-dir": { type: "string" },
    "agy-bin": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    help: { type: "boolean", default: false }
  } })
  if (values.help) {
    console.log("usage: bun scripts/agy-agents.ts (--all | --profile <name>...) [--dry-run] [--manifest <file>] [--agents-dir <dir>] [--t3-bin-dir <dir> [--agy-bin <file>]]")
    return
  }
  if (values.all === (values.profile.length > 0)) throw new Error("select --all or --profile <name>, not both")
  const registration = resolve(process.env.HPROF_CONFIG ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "hprof", "default.json"))
  const manifest = resolve(values.manifest ?? JSON.parse(readFileSync(registration, "utf8")).manifest)
  const data = JSON.parse(readFileSync(manifest, "utf8")) as {
    profiles: Record<string, Profile>; hooks?: HookCatalog; mcp?: { base?: string[] }
  }
  const names = values.all ? Object.keys(data.profiles) : [...new Set(values.profile)]
  const agentsDir = resolve(values["agents-dir"] ?? join(homedir(), ".gemini", "config", "agents"))
  const t3BinDir = values["t3-bin-dir"] ? resolve(values["t3-bin-dir"]) : undefined
  const agy = values["agy-bin"] ? Bun.which(resolve(values["agy-bin"])) : Bun.which("agy")
  if (t3BinDir && (!agy || process.platform === "win32")) throw new Error("T3 shims require an installed agy and a POSIX host")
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
    const hooks = selectHooks(data.hooks, profile.hooks, "antigravity")
    if (hooks.length) throw new Error(`${name}: PLAN_HOOK_UNSUPPORTED. ${AGY_HOOK_REFUSAL} Selected: ${hooks.map((hook) => hook.id).join(", ")}.`)
    const skills = (JSON.parse(r.stdout.toString()) as { selected: Selected[] }).selected.map(s => s.path)
    const metadata = stringify({ name, description: profile.purpose, mainAgent: true, subagent: false, tools: [...AGY_TOOLS], skills })
    const body = `---\n${metadata}---\n\n# System Prompt\n\n${profile.purpose}\n\nUse the configured profile skills when relevant. Resolve skill-relative references from each canonical skill directory.\n`
    const content = `${body}\n<!-- hprof-agy v1 sha256:${digest(body)} -->\n`
    const file = join(agentsDir, `${name}.md`)
    if (present(join(agentsDir, name))) throw new Error(`${name}: a native folder agent already exists`)
    const artifacts = [{ file, content, mode: 0o600, hint: `agy --agent ${name}` }]
    if (t3BinDir) {
      const shim = renderT3AgyShim(agy!, name, file)
      artifacts.push({ file: join(t3BinDir, name, "agy"), content: `${shim}\n# hprof-agy v1 sha256:${digest(shim)}\n`, mode: 0o700, hint: `T3 Antigravity binary path (hprof ${name} (agy))` })
    }
    return artifacts.map(artifact => {
      let before: string | undefined
      if (present(artifact.file)) {
        if (!lstatSync(artifact.file).isFile()) throw new Error(`${name}: export is not a regular file`)
        before = readFileSync(artifact.file, "utf8")
        if (!owned(before)) throw new Error(`${name}: refusing to overwrite an unowned or modified export`)
      }
      return { ...artifact, name, before, count: skills.length }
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
    console.log(`${plan.name}: ${changed ? values["dry-run"] ? "would write" : "wrote" : "unchanged"} ${plan.file} (${plan.count} skills); ${plan.hint}`)
  }
  console.log("Skills-only native agents: ambient skills/plugins remain available; models, permissions, sign-in and MCP defaults stay native. No session started.")
}

try { main() } catch (e) {
  console.error(`agy-agents: ${e instanceof Error ? e.message : "export failed"}`)
  process.exitCode = 1
}
