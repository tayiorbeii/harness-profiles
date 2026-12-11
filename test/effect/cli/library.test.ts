// Library seam: importing the package entry runs nothing; callers own the runtime.
import { BunServices } from "@effect/platform-bun"
import { expect, test } from "bun:test"
import { Effect, Exit } from "effect"
import * as path from "node:path"
import { fixture } from "../domain/fixture.ts"

test("src/index.ts exposes Effects only; the caller provides services and runs them", async () => {
  const before = process.listenerCount("SIGINT")
  const lib = await import("../../../src/index.ts")
  expect(process.listenerCount("SIGINT")).toBe(before) // no runMain/runtime installed by import
  const f = fixture()
  const plan = await Effect.runPromise(
    Effect.flatMap(lib.loadManifest(f.file), (m) => lib.planProfile(m, "dev")).pipe(Effect.provide(BunServices.layer))
  )
  expect(plan.selected.map((s) => s.id)).toEqual(["alpha", "gamma"])
  const missing = await Effect.runPromiseExit(lib.loadManifest(path.join(f.root, "absent.json")).pipe(Effect.provide(BunServices.layer)))
  expect(Exit.isFailure(missing)).toBe(true)
  const self = { kind: "source" as const, executable: "/opt/bun", args: ["/opt/hprof/src/main.ts"] }
  expect(lib.commandDescriptor(self, await Effect.runPromise(lib.loadManifest(f.file).pipe(Effect.provide(BunServices.layer))), "dev", "pi", "strict").executable).toBe("/opt/bun")
})
