/** `hprof rollback <manifest> <profile> [agent] [--json]` — reselect the previous owned generation. */
import { Effect } from "effect"
import { Command } from "effect/cli"
import { ViewHost } from "../views/host.ts"
import { rollbackView } from "../views/transactions.ts"
import { report, viewArgs, viewTarget } from "./apply.ts"
import { renderFailures } from "./output.ts"

export const rollbackCommand = Command.make("rollback", viewArgs, ({ agent, json, manifest, profile }) =>
  Effect.gen(function*() {
    const result = yield* rollbackView(yield* viewTarget(manifest, profile, agent))
    yield* report(json, result, `current generation ${result.current}; ${result.restored}`)
  }).pipe(renderFailures(json ? "json" : "human"))).pipe(
    Command.withDescription("Select the previous owned generation (pointer only)"),
    Command.provide(ViewHost.layer)
  )
