// Child process for crash tests: `bun crash.ts <apply|remove> <manifest> <rename|remove> <path-suffix> <exit-code>`.
// rename: exit before renaming a path ending in suffix; remove: exit right after removing it.
// process.exit skips every finalizer, like a kill: the writer lock and journal stay behind.
import { Effect, FileSystem } from "effect"
import { loadManifest } from "../../../src/domain/manifest.ts"
import { planProfile } from "../../../src/domain/plan.ts"
import { applyView, removeView } from "../../../src/views/transactions.ts"
import { realFs, run } from "./helpers.ts"

const [operation, manifest, method, suffix, code] = process.argv.slice(2) as [string, string, string, string, string]
const fs: Partial<FileSystem.FileSystem> = method === "rename"
  ? { rename: (from, to) => from.endsWith(suffix) ? Effect.sync(() => process.exit(Number(code))) : realFs.rename(from, to) }
  : { remove: (file, options) => Effect.tap(realFs.remove(file, options), () => file.endsWith(suffix) ? Effect.sync(() => process.exit(Number(code))) : Effect.void) }
const replan = Effect.flatMap(loadManifest(manifest), (m) => planProfile(m, "dev"))
await run(Effect.flatMap(replan, (plan) => operation === "apply" ? Effect.asVoid(applyView(plan, replan)) : Effect.asVoid(removeView(plan))), { fs })
process.exit(0)
