// Exhaustive interleaving model of the owned-view writer lock and B1 recovery
// takeover (src/views/lock.ts). Each step is one real filesystem operation;
// any interleaving of actors' steps is explored (DFS, visited-state set).
//
// Safety properties checked in every reachable state:
//   P1 mutual exclusion: at most one live actor is inside its critical section.
//   P2 no live eviction: `.lock` is only unlinked when it holds the unlinker's
//      own token or a dead owner's record.

export type Variant = "correct" | "no-reread-under-gate" | "no-gate"
type Pc =
  | "start" | "read" | "gate" | "recheck" | "liveness" | "unlink" | "acquire" | "dropGate"
  | "create" | "critical" | "leave" | "releaseRead" | "releaseUnlink" | "done" | "crashed"

interface Actor {
  readonly id: string
  readonly role: "writer" | "recoverer"
  readonly pc: Pc
  readonly observed: string | null
  readonly releaseSeen: string | null
}
interface State {
  readonly lock: string | null // token == owner id
  readonly gate: string | null
  readonly dead: ReadonlyArray<string>
  readonly crashes: number
  readonly actors: ReadonlyArray<Actor>
}
export interface Result {
  readonly states: number
  readonly violation: { readonly property: string; readonly trace: ReadonlyArray<string> } | null
}

const isDead = (s: State, owner: string) => s.dead.includes(owner)
const set = (s: State, i: number, actor: Partial<Actor>, rest: Partial<State> = {}): State => ({
  ...s,
  ...rest,
  actors: s.actors.map((a, j) => j === i ? { ...a, ...actor } : a)
})
const dropGate = (s: State, id: string) => s.gate === id ? null : s.gate

/** Successor states of actor i taking its next step (with a label for traces). */
const step = (s: State, i: number, variant: Variant, maxCrashes: number): Array<[string, State] | ["VIOLATION:P2", State]> => {
  const a = s.actors[i]!
  const out: Array<[string, State]> = []
  const fail = (label: string, rest: Partial<State> = {}) => out.push([`${a.id}: ${label}`, set(s, i, { pc: "done" }, { gate: dropGate(s, a.id), ...rest })])
  switch (a.pc) {
    case "start": // recoverer: lstat(.lock); writer: go create
      if (a.role === "writer" || s.lock === null) out.push([`${a.id}: no lock -> create`, set(s, i, { pc: "create" })])
      else out.push([`${a.id}: lock exists`, set(s, i, { pc: "read" })])
      break
    case "read": // readMetadataText(.lock) before the gate
      if (s.lock === null) fail("lock vanished before read")
      else out.push([`${a.id}: observed ${s.lock}`, set(s, i, { pc: variant === "no-gate" ? "recheck" : "gate", observed: s.lock })])
      break
    case "gate": // exclusive create .lock.takeover
      if (s.gate !== null) fail("gate held")
      else out.push([`${a.id}: gate acquired`, set(s, i, { pc: "recheck" }, { gate: a.id })])
      break
    case "recheck": // re-read under the gate; text must be unchanged
      if (variant !== "no-reread-under-gate" && s.lock !== a.observed) fail(`lock changed (${s.lock})`)
      else out.push([`${a.id}: recheck ok`, set(s, i, { pc: "liveness" })])
      break
    case "liveness": // kill(observed.pid, 0)
      if (!isDead(s, a.observed!)) fail(`owner ${a.observed} alive`)
      else out.push([`${a.id}: ${a.observed} dead`, set(s, i, { pc: "unlink" })])
      break
    case "unlink": { // unlink(.lock) -- whatever it holds now
      const victim = s.lock
      const next = set(s, i, { pc: "acquire" }, { lock: null })
      if (victim !== null && victim !== a.id && !isDead(s, victim)) return [["VIOLATION:P2", next]]
      out.push([`${a.id}: unlinked ${victim}`, next])
      break
    }
    case "acquire": // exclusive create .lock (an ordinary writer may win)
      if (s.lock !== null) fail("primary taken (fail closed)")
      else out.push([`${a.id}: lock acquired`, set(s, i, { pc: "dropGate" }, { lock: a.id })])
      break
    case "dropGate":
      out.push([`${a.id}: gate released`, set(s, i, { pc: "critical" }, { gate: dropGate(s, a.id) })])
      break
    case "create": // ordinary withLock
      if (s.lock !== null) fail("view locked")
      else out.push([`${a.id}: lock acquired`, set(s, i, { pc: "critical" }, { lock: a.id })])
      break
    case "critical":
      out.push([`${a.id}: enter critical`, set(s, i, { pc: "leave" })])
      break
    case "leave":
      out.push([`${a.id}: leave critical`, set(s, i, { pc: "releaseRead" })])
      break
    case "releaseRead": // lstat + read token
      out.push([`${a.id}: release reads ${s.lock}`, set(s, i, { pc: "releaseUnlink", releaseSeen: s.lock })])
      break
    case "releaseUnlink": {
      if (a.releaseSeen !== a.id) { out.push([`${a.id}: not ours, keep`, set(s, i, { pc: "done" })]); break }
      const victim = s.lock
      const next = set(s, i, { pc: "done" }, { lock: null })
      if (victim !== null && victim !== a.id && !isDead(s, victim)) return [["VIOLATION:P2", next]]
      out.push([`${a.id}: released`, next])
      break
    }
  }
  // A kill at any point while holding resources (no finalizers run).
  if (s.crashes < maxCrashes && a.pc !== "done" && a.pc !== "crashed" && (s.lock === a.id || s.gate === a.id)) {
    out.push([`${a.id}: CRASH`, set(s, i, { pc: "crashed" }, { dead: [...s.dead, a.id], crashes: s.crashes + 1 })])
  }
  return out
}

const inCritical = (s: State) => s.actors.filter((a) => a.pc === "leave" && !isDead(s, a.id)).length

export const explore = (variant: Variant, roles: ReadonlyArray<"writer" | "recoverer">, maxCrashes = 1): Result => {
  const initial: State = {
    lock: "D", // left behind by a crashed writer D
    gate: null,
    dead: ["D"],
    crashes: 0,
    actors: roles.map((role, k) => ({ id: `${role === "writer" ? "W" : "R"}${k + 1}`, role, pc: "start", observed: null, releaseSeen: null }))
  }
  const seen = new Set<string>()
  const stack: Array<[State, ReadonlyArray<string>]> = [[initial, []]]
  while (stack.length) {
    const [s, trace] = stack.pop()!
    const key = JSON.stringify(s)
    if (seen.has(key)) continue
    seen.add(key)
    if (inCritical(s) > 1) return { states: seen.size, violation: { property: "P1 mutual exclusion", trace } }
    for (let i = 0; i < s.actors.length; i++) {
      for (const [label, next] of step(s, i, variant, maxCrashes)) {
        if (label === "VIOLATION:P2") {
          return { states: seen.size, violation: { property: "P2 live lock evicted", trace: [...trace, `${s.actors[i]!.id}: unlinked live ${s.lock}`] } }
        }
        stack.push([next, [...trace, label]])
      }
    }
  }
  return { states: seen.size, violation: null }
}
