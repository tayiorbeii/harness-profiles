#!/usr/bin/env bun
// TEST-ONLY entry: the production `hprof t3-pi` path (runT3Invocation -> runT3Host -> guarded SDK host ->
// stock runRpcMode, caller-group lifetime, native status) with ONE explicit synthetic trusted role-policy
// seam: real sessions are admitted with NO tools and NO T3 hook (the --extension path is parsed and then
// not loaded). This isolates persistent ownership for fresh/--session starts from supervision; the
// production real role (hook prepared, tools on) is exercised by t3-real-session.test.ts.
// argv: PROFILE VARIANT -- PI_ARGV...
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Effect, Result } from "effect"
import { exitWith } from "../../../src/cli/run.ts"
import { defaultRoleAdmission, type T3HostRole, T3RolePolicy } from "../../../src/integrations/t3/host.ts"
import { runT3Invocation } from "../../../src/integrations/t3/launch.ts"
import { parseT3Invocation, type T3Invocation } from "../../../src/integrations/t3/roles.ts"

const admit = (invocation: T3Invocation) => {
  const { role } = invocation
  if (role.role !== "real") return defaultRoleAdmission(invocation)
  return Effect.succeed<T3HostRole>({
    sessions: role.startup.kind === "session" ? { kind: "file", file: role.startup.file } : { kind: "fresh" },
    tools: "none",
    providerModules: true,
    selection: role.selection
  })
}

const parsed = parseT3Invocation(process.argv.slice(2))
const program = Result.isFailure(parsed)
  ? Effect.sync(() => {
    process.stderr.write(`synthetic-entry: ${parsed.failure.code}\n`)
    process.exit(2)
  })
  : runT3Invocation(parsed.success).pipe(
    Effect.provideService(T3RolePolicy, { admit }),
    Effect.flatMap((outcome) =>
      Effect.andThen(Effect.sync(() => process.stdout.write(outcome.stdout)), outcome.native ? exitWith(outcome.native) : Effect.void)
    ),
    Effect.catch((error: any) =>
      Effect.sync(() => {
        if (error?._tag === "CliExit") process.exit(error.exitCode)
        process.stderr.write(`synthetic-entry: error[${error?.code ?? "UNKNOWN"}]: ${error?.message ?? String(error)}\n`)
        process.exit(1)
      })
    )
  )

program.pipe(Effect.provide(BunServices.layer), BunRuntime.runMain({ disableErrorReporting: true }))
