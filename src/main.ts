#!/usr/bin/env bun
// Executable edge: compose the Bun platform services once and run the CLI.
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Console, Effect } from "effect"
import { runCli } from "./cli/app.ts"

// Write plain UTF-8 lines so FORCE_COLOR in a caller's environment never injects ANSI
// escape codes into stderr diagnostics or --json error output.
const plainConsole: Console.Console = Object.assign(Object.create(globalThis.console), {
  log: (...args: ReadonlyArray<unknown>) => {
    process.stdout.write(`${args.map(String).join(" ")}\n`)
  },
  error: (...args: ReadonlyArray<unknown>) => {
    process.stderr.write(`${args.map(String).join(" ")}\n`)
  }
})

runCli(process.argv.slice(2)).pipe(
  Effect.provideService(Console.Console, plainConsole),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain({ disableErrorReporting: true })
)
