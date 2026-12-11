/**
 * Bounded explicit-state model of the T3 persistent-session ownership protocol
 * (`src/integrations/t3/ownership.ts`, `src/integrations/t3/host.ts`, the
 * guarded composition's adopt/release points in `native/pi/session-host.ts`).
 *
 * Processes: TWO launchers, each up to two incarnations. An incarnation is an
 * hprof parent plus its SDK host (separate liveness: T3's group KILL kills both;
 * a host can die alone; a parent killed by pid alone orphans its host). Each
 * incarnation has its own invocation root. ONE persistent session S1 (owned,
 * on disk) is the resume target of both launchers; launcher 0's first
 * incarnation may additionally fork it into a generated path S2 (Pi writes S2
 * inside the fork call, before hprof adopts it) and launcher 1 may target S2.
 *
 * Every filesystem mutation is one step, at the granularity of the real code:
 * exclusive lease create (link), lease read, takeover-gate create, byte-identity
 * re-read, unlink, gate release, owner-record publish, invocation-root
 * mkdir/owner.json/host.json/recover/rm. Crashes (bounded count) may strike
 * between any two steps. Owner liveness is judged by exact incarnation identity
 * (pid + start time); a reused pid is a different identity.
 *
 * Properties checked in every reachable state:
 * - SINGLE_WRITER: at most one live host writes each session file;
 * - NO_LIVE_DELETION: no lease of a live other host is unlinked, and no
 *   invocation root with a live parent or host is removed;
 * - TRANSCRIPTS_KEPT: no step ever deletes a session file (structural: the
 *   model has no such step; asserted on S1 for the record).
 *
 * Broken variants (each must FAIL first, so the checks can fail):
 * - `no-reread`: takeover unlinks without re-reading the lease under the gate;
 * - `release-before-teardown`: the host releases its lease while still writing;
 * - `owner-only-root-recovery`: a root is reclaimed when its hprof owner is
 *   dead, ignoring its host record;
 * - `record-before-lease`: a generated path's owner record is published
 *   before its lease.
 *
 * This is bounded exploration of a model, not a proof of the implementation.
 */

export type Variant = "production" | "no-reread" | "release-before-teardown" | "owner-only-root-recovery" | "record-before-lease"
type Session = "S1" | "S2"

interface Incarnation {
  started: boolean
  pa: boolean // hprof parent alive
  ha: boolean // session host alive
  p: string // parent pc
  h: string // host pc
  s: Session | null // resume target
  obs: number | null // observed lease generation (takeover)
  w: Array<Session> // sessions this host is writing
  rel: Session | null // parent cleanup: session whose lease it is releasing
  owner: number | null // lease owner observed by the host (takeover)
}

interface State {
  inc: Array<Incarnation>
  lease: Record<Session, [number, number] | null> // [owner incarnation, generation]
  gate: Record<Session, number | null>
  record: Record<Session, boolean>
  file: Record<Session, boolean>
  roots: Record<string, [boolean, boolean]> // inc -> [owner.json, host.json]
  gen: number
  crashes: number
  violation: string | null
}

/** Exploration bounds: crash budget, whether launcher 0 forks to S2, whether launchers restart once. */
export interface Bounds {
  readonly crashes: number
  readonly fork: boolean
  readonly restarts: boolean
}

export interface ModelResult {
  readonly variant: Variant
  readonly bounds: Bounds
  readonly states: number
  readonly transitions: number
  readonly violation: string | null
  readonly trace: ReadonlyArray<string>
}

const SESSIONS: ReadonlyArray<Session> = ["S1", "S2"]
const INCARNATIONS = 4 // launcher l owns incarnations 2l and 2l+1

const initial = (): State => ({
  inc: Array.from({ length: INCARNATIONS }, () => ({ started: false, pa: false, ha: false, p: "-", h: "-", s: null, obs: null, w: [], rel: null, owner: null })),
  lease: { S1: null, S2: null },
  gate: { S1: null, S2: null },
  record: { S1: true, S2: false },
  file: { S1: true, S2: false },
  roots: {},
  gen: 0,
  crashes: 0,
  violation: null
})

const clone = (s: State): State => JSON.parse(JSON.stringify(s))
const hostAlive = (s: State, i: number) => s.inc[i]!.ha
const ownerDead = (s: State, i: number) => !s.inc[i]!.pa
const hostDead = (s: State, i: number) => !s.inc[i]!.ha

/** Enabled steps from `s`: [label, successor]. */
const successors = (s: State, variant: Variant, bounds: Bounds): Array<[string, State]> => {
  const maxCrashes = bounds.crashes
  const out: Array<[string, State]> = []
  const step = (label: string, mutate: (n: State) => void) => {
    const n = clone(s)
    mutate(n)
    out.push([label, n])
  }

  for (let i = 0; i < INCARNATIONS; i++) {
    const me = s.inc[i]!
    const launcher = Math.floor(i / 2)
    // Start: a launcher's first incarnation any time; its second once the first's parent is gone.
    if (!me.started) {
      const first = i % 2 === 0
      if (first ? true : bounds.restarts && s.inc[i - 1]!.started && !s.inc[i - 1]!.pa) {
        const targets: Array<Session> = launcher === 1 && bounds.fork ? ["S1", "S2"] : ["S1"]
        for (const target of targets) {
          step(`${i}:start(${target})`, (n) => {
            Object.assign(n.inc[i]!, { started: true, pa: true, p: "mkdir", s: target })
          })
        }
      }
      continue
    }

    // ---- hprof parent (host.ts) ----
    if (me.pa) {
      switch (me.p) {
        case "mkdir":
          step(`${i}:mkdir-root`, (n) => { n.roots[i] = [false, false]; n.inc[i]!.p = "owner" })
          break
        case "owner":
          step(`${i}:write-owner.json`, (n) => { n.roots[i]![0] = true; n.inc[i]!.p = "recover" })
          break
        case "recover":
          step(`${i}:recover-roots`, (n) => {
            for (const key of Object.keys(n.roots)) {
              const j = Number(key)
              if (j === i) continue
              const [owner, host] = n.roots[key]!
              const reclaim = variant === "owner-only-root-recovery" ? owner && ownerDead(n, j) : owner && host && ownerDead(n, j) && hostDead(n, j)
              if (reclaim) {
                if (n.inc[j]!.pa || n.inc[j]!.ha) n.violation ??= `NO_LIVE_DELETION: incarnation ${i} removed the root of live incarnation ${j}`
                delete n.roots[key]
              }
            }
            n.inc[i]!.p = "spawn"
          })
          break
        case "spawn":
          step(`${i}:spawn-host`, (n) => { Object.assign(n.inc[i]!, { ha: true, h: "check", p: "host.json" }) })
          break
        case "host.json":
          step(`${i}:write-host.json`, (n) => { n.roots[i]![1] = true; n.inc[i]!.p = "wait" })
          break
        case "wait":
          // Reap: only once the host has exited.
          if (!me.ha) step(`${i}:reap`, (n) => { n.inc[i]!.p = "release-scan" })
          break
        case "release-scan": {
          // releaseInvocationLeases: leases naming this invocation and the reaped host pid.
          const ours = SESSIONS.filter((x) => s.lease[x]?.[0] === i)
          if (ours.length === 0) step(`${i}:release-none`, (n) => { n.inc[i]!.p = "rm" })
          for (const x of ours) step(`${i}:release-gate(${x})`, (n) => {
            if (n.gate[x] === null) { n.gate[x] = i; n.inc[i]!.rel = x; n.inc[i]!.obs = n.lease[x]![1]; n.inc[i]!.p = "release-unlink" } else n.inc[i]!.p = "rm"
          })
          break
        }
        case "release-unlink":
          step(`${i}:release-unlink(${me.rel})`, (n) => {
            const x = n.inc[i]!.rel!
            const lease = n.lease[x]
            if (lease && lease[1] === n.inc[i]!.obs) {
              if (lease[0] !== i && hostAlive(n, lease[0])) n.violation ??= `NO_LIVE_DELETION: parent ${i} unlinked the live lease of ${lease[0]}`
              n.lease[x] = null
            }
            n.inc[i]!.p = "release-ungate"
          })
          break
        case "release-ungate":
          step(`${i}:release-ungate(${me.rel})`, (n) => {
            const x = n.inc[i]!.rel!
            if (n.gate[x] === i) n.gate[x] = null
            n.inc[i]!.rel = null
            n.inc[i]!.p = "release-scan"
          })
          break
        case "rm":
          step(`${i}:rm-root`, (n) => { delete n.roots[i]; Object.assign(n.inc[i]!, { p: "done", pa: false }) })
          break
      }
    }

    // ---- session host (ownership.mjs policy + guarded composition) ----
    if (me.ha) {
      const target = me.s!
      const exit = (n: State, label?: string) => { void label; Object.assign(n.inc[i]!, { ha: false, h: "exited", w: [] }) }
      switch (me.h) {
        case "check":
          step(`${i}:check-record(${target})`, (n) => { if (n.record[target]) n.inc[i]!.h = "create" ; else exit(n) })
          break
        case "create":
          step(`${i}:lease-create(${target})`, (n) => {
            if (n.lease[target] === null) { n.lease[target] = [i, ++n.gen]; n.inc[i]!.h = "active" } else { n.inc[i]!.obs = n.lease[target]![1]; n.inc[i]!.h = "judge"; n.inc[i]!.owner = n.lease[target]![0] }
          })
          break
        case "judge":
          step(`${i}:judge-owner(${target})`, (n) => {
            const owner = n.inc[i]!.owner!
            if (owner === i || hostAlive(n, owner)) exit(n) // busy (alive) — never signalled
            else n.inc[i]!.h = "gate"
          })
          break
        case "gate":
          step(`${i}:gate-create(${target})`, (n) => { if (n.gate[target] === null) { n.gate[target] = i; n.inc[i]!.h = "reread" } else exit(n) })
          break
        case "reread":
          step(`${i}:gate-reread(${target})`, (n) => {
            const same = n.lease[target] !== null && n.lease[target]![1] === n.inc[i]!.obs
            if (variant === "no-reread" || same) n.inc[i]!.h = "unlink"
            else { if (n.gate[target] === i) n.gate[target] = null; exit(n) }
          })
          break
        case "unlink":
          step(`${i}:takeover-unlink(${target})`, (n) => {
            const lease = n.lease[target]
            if (lease && lease[0] !== i && hostAlive(n, lease[0])) n.violation ??= `NO_LIVE_DELETION: host ${i} unlinked the live lease of ${lease[0]}`
            n.lease[target] = null
            n.inc[i]!.h = "recreate"
          })
          break
        case "recreate":
          step(`${i}:lease-recreate(${target})`, (n) => {
            if (n.lease[target] === null) { n.lease[target] = [i, ++n.gen]; n.inc[i]!.h = "ungate" } else { if (n.gate[target] === i) n.gate[target] = null; exit(n) }
          })
          break
        case "ungate":
          step(`${i}:gate-release(${target})`, (n) => { if (n.gate[target] === i) n.gate[target] = null; n.inc[i]!.h = "active" })
          break
        case "active":
          // Pi opens and writes the session.
          step(`${i}:activate(${target})`, (n) => { n.inc[i]!.w = [target]; n.inc[i]!.h = "writing" })
          break
        case "writing":
          if (variant === "release-before-teardown") {
            step(`${i}:release-early(${target})`, (n) => { if (n.lease[target]?.[0] === i) n.lease[target] = null; n.inc[i]!.h = "teardown-late" })
          } else {
            step(`${i}:teardown(${target})`, (n) => { n.inc[i]!.w = []; n.inc[i]!.h = "release" })
          }
          // Launcher 0's first incarnation may fork S1 into the generated S2 once.
          if (bounds.fork && i === 0 && target === "S1" && !s.file.S2) {
            step(`${i}:fork-generate(S2)`, (n) => { n.file.S2 = true; n.inc[i]!.w = ["S1", "S2"]; n.inc[i]!.h = "fork-teardown" })
          }
          break
        case "teardown-late":
          step(`${i}:teardown(${target})`, (n) => { n.inc[i]!.w = []; exit(n) })
          break
        case "release":
          step(`${i}:release(${target})`, (n) => {
            if (n.lease[target]?.[0] === i) n.lease[target] = null
            exit(n)
          })
          break
        case "fork-teardown":
          step(`${i}:fork-teardown(S1)`, (n) => { n.inc[i]!.w = ["S2"]; n.inc[i]!.h = variant === "record-before-lease" ? "fork-record" : "fork-lease" })
          break
        case "fork-lease":
          step(`${i}:adopt-lease(S2)`, (n) => {
            if (n.lease.S2 === null) { n.lease.S2 = [i, ++n.gen]; n.inc[i]!.h = variant === "record-before-lease" ? "fork-release" : "fork-record" } else exit(n)
          })
          break
        case "fork-record":
          step(`${i}:adopt-record(S2)`, (n) => { n.record.S2 = true; n.inc[i]!.h = variant === "record-before-lease" ? "fork-lease" : "fork-release" })
          break
        case "fork-release":
          step(`${i}:release-previous(S1)`, (n) => { if (n.lease.S1?.[0] === i) n.lease.S1 = null; Object.assign(n.inc[i]!, { s: "S2", h: "writing" }) })
          break
      }
    }

    // ---- crashes ----
    if (s.crashes < maxCrashes && (me.pa || me.ha)) {
      if (me.pa && me.ha) step(`${i}:group-KILL`, (n) => { n.crashes++; Object.assign(n.inc[i]!, { pa: false, ha: false, w: [] }) })
      if (me.ha) step(`${i}:host-dies`, (n) => { n.crashes++; Object.assign(n.inc[i]!, { ha: false, h: "exited", w: [] }) })
      if (me.pa) step(`${i}:parent-dies`, (n) => { n.crashes++; n.inc[i]!.pa = false })
    }
  }
  return out
}

const check = (s: State): string | null => {
  if (s.violation) return s.violation
  for (const x of SESSIONS) {
    const writers = s.inc.map((inc, i) => (inc.ha && inc.w.includes(x) ? i : -1)).filter((i) => i >= 0)
    if (writers.length > 1) return `SINGLE_WRITER: ${x} written by live hosts ${writers.join(" and ")}`
  }
  if (!s.file.S1) return "TRANSCRIPTS_KEPT: S1 deleted"
  return null
}

/** Compact, order-stable state key. */
const key = (s: State): string =>
  s.inc.map((x) => x.started ? `${+x.pa}${+x.ha}${x.p},${x.h},${x.s},${x.obs},${x.w.join("")},${x.rel},${x.owner}` : "-").join("|") +
  `#${s.lease.S1?.join(".")},${s.lease.S2?.join(".")},${s.gate.S1},${s.gate.S2},${+s.record.S2},${+s.file.S2},` +
  Object.keys(s.roots).sort().map((k) => `${k}:${+s.roots[k]![0]}${+s.roots[k]![1]}`).join(";") + `,${s.gen},${s.crashes}`

/** Exploration of every reachable state within the bounds; stops at the first violation with its trace. */
export const explore = (variant: Variant, bounds: Bounds): ModelResult => {
  const start = initial()
  const seen = new Map<string, { parent: string | null; label: string }>([[key(start), { parent: null, label: "init" }]])
  let frontier: Array<State> = [start]
  let transitions = 0
  while (frontier.length > 0) {
    const next: Array<State> = []
    for (const s of frontier) {
      const k = key(s)
      for (const [label, n] of successors(s, variant, bounds)) {
        transitions++
        const nk = key(n)
        if (seen.has(nk)) continue
        seen.set(nk, { parent: k, label })
        const violation = check(n)
        if (violation) {
          const trace: Array<string> = []
          for (let at: string | null = nk; at !== null; at = seen.get(at)!.parent) trace.unshift(seen.get(at)!.label)
          return { variant, bounds, states: seen.size, transitions, violation, trace }
        }
        next.push(n)
      }
    }
    frontier = next
  }
  return { variant, bounds, states: seen.size, transitions, violation: null, trace: [] }
}
