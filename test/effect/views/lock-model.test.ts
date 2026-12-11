// Bounded exhaustive check of the lock/takeover protocol (lock-model.ts) plus
// a real-code twin replaying the B1 counterexample against withRecoveryLock.
import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Fiber } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { withRecoveryLock } from "../../../src/views/lock.ts"
import { viewLocation } from "../../../src/views/transactions.ts"
import { fixture } from "../domain/fixture.ts"
import { explore } from "./lock-model.ts"
import { current, layer, realFs } from "./helpers.ts"

const bounds = [
  ["recoverer", "recoverer", "writer"],
  ["recoverer", "recoverer", "recoverer"],
  ["recoverer", "writer", "writer"]
] as const

describe("lock/takeover interleavings (bounded: 3 actors, initial dead lock, <=1 crash)", () => {
  for (const roles of bounds) {
    test(`correct protocol holds for ${roles.join("+")}`, () => {
      const result = explore("correct", roles, 1)
      expect(result.violation).toBeNull()
      expect(result.states).toBeGreaterThan(100)
      console.log(`model correct ${roles.join("+")}: ${result.states} states, no violation`)
    })
  }

  test("broken guard: unlinking without re-reading the lock under the gate is found", () => {
    const result = explore("no-reread-under-gate", ["recoverer", "recoverer"], 0)
    expect(result.violation?.property).toBe("P2 live lock evicted")
    console.log(`counterexample (no re-read):\n  ${result.violation!.trace.join("\n  ")}`)
  })

  test("broken guard: re-reading without the takeover gate is found", () => {
    const result = explore("no-gate", ["recoverer", "recoverer"], 0)
    expect(result.violation?.property).toBe("P2 live lock evicted")
    console.log(`counterexample (no gate):\n  ${result.violation!.trace.join("\n  ")}`)
  })
})

describe("real-code twin of the no-re-read counterexample", () => {
  test("R2 completes a takeover between R1's observation and R1's gate; R1 must not evict R2", async () => {
    const f = fixture(); const p = await current(f); const root = viewLocation(p)
    fs.mkdirSync(root, { recursive: true })
    const lock = path.join(root, ".lock")
    fs.writeFileSync(lock, JSON.stringify({ pid: 999999, host: os.hostname(), token: "D" }))
    let inside = 0; let maxInside = 0
    const critical = (body: Effect.Effect<void>) =>
      Effect.acquireUseRelease(Effect.sync(() => { inside++; maxInside = Math.max(maxInside, inside) }), () => body, () => Effect.sync(() => { inside-- }))

    const outcome = await Effect.runPromise(Effect.gen(function*() {
      const r2Inside = yield* Deferred.make<void>()
      const r1Done = yield* Deferred.make<void>()
      let r2: Fiber.Fiber<unknown, unknown> | undefined
      // R1's first read of .lock (its pre-gate observation) lets R2 run a full takeover first.
      let observed = false
      const readFile = (file: string) =>
        Effect.tap(realFs.readFile(file), () =>
          file === lock && !observed
            ? Effect.gen(function*() {
              observed = true
              r2 = yield* Effect.forkChild(
                withRecoveryLock(root, critical(Effect.andThen(Deferred.succeed(r2Inside, undefined), Deferred.await(r1Done))))
                  .pipe(Effect.provide(layer()))
              )
              yield* Deferred.await(r2Inside)
            })
            : Effect.void)
      const r1 = yield* Effect.exit(withRecoveryLock(root, critical(Effect.void)).pipe(Effect.provide(layer({ fs: { readFile } }))))
      yield* Deferred.succeed(r1Done, undefined)
      yield* Fiber.await(r2!)
      return r1
    }))
    expect(outcome._tag).toBe("Failure")
    expect(JSON.stringify(outcome)).toContain("VIEW_LOCK_CHANGED")
    expect(maxInside).toBe(1)
    expect(fs.existsSync(lock)).toBe(false) // R2 released its own lock
  })
})
