// Bounded ownership-protocol model (test/effect/t3/ownership-model.ts): two launchers, one persistent
// session (plus the generated fork target), distinct invocation roots, crashes between mutations.
// Each deliberately broken variant must FAIL at a bound where production is then explored exhaustively
// without a violation. Results are "checked at these bounds", never a proof.
// HPROF_OWNERSHIP_MODEL=full also explores the larger bounds (about 2 minutes).
import { describe, expect, test } from "bun:test"
import { type Bounds, explore, type Variant } from "./t3/ownership-model.ts"

const RESTARTS: Bounds = { crashes: 1, fork: false, restarts: true }
const FORK: Bounds = { crashes: 1, fork: true, restarts: false }

const broken = (variant: Variant, bounds: Bounds, property: string) => {
  const result = explore(variant, bounds)
  expect(result.violation, `${variant} at ${JSON.stringify(bounds)}`).toContain(property)
  expect(result.trace.length).toBeGreaterThan(1)
  return result
}

describe("T3 ownership protocol model", () => {
  test("broken first: each weakened variant reaches a violation", () => {
    broken("no-reread", RESTARTS, "NO_LIVE_DELETION")
    broken("release-before-teardown", RESTARTS, "SINGLE_WRITER")
    broken("owner-only-root-recovery", RESTARTS, "NO_LIVE_DELETION")
    broken("record-before-lease", FORK, "SINGLE_WRITER")
  })

  test("production: no violation in any reachable state at the same bounds", () => {
    for (const bounds of [RESTARTS, FORK]) {
      const result = explore("production", bounds)
      expect(result.violation, result.trace.join(" > ")).toBeNull()
      // Exhaustive at these bounds (numbers reported in the packet, not asserted as a proof).
      expect(result.states).toBeGreaterThan(1000)
    }
  }, 60_000)

  test.skipIf(process.env.HPROF_OWNERSHIP_MODEL !== "full")("full bounds: fork + restarts with one crash, and two crashes without fork", () => {
    for (const bounds of [{ crashes: 1, fork: true, restarts: true }, { crashes: 2, fork: false, restarts: true }]) {
      const result = explore("production", bounds)
      process.stderr.write(`ownership model ${JSON.stringify(bounds)}: ${result.states} states, ${result.transitions} transitions, violation ${result.violation}\n`)
      expect(result.violation).toBeNull()
    }
  }, 600_000)
})
