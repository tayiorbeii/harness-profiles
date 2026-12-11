// Disposable canonical-source fixture (port of test/helpers.js) shared by the Effect suites.
import { BunFileSystem } from "@effect/platform-bun"
import { afterEach } from "bun:test"
import { Effect } from "effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

export interface Fixture {
  readonly root: string
  readonly file: string
  readonly data: any
  readonly skill: (relative: string, name?: string) => string
  readonly save: () => void
  readonly write: (relative: string, body: string) => void
}

export const fixture = (): Fixture => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hprof-effect-")))
  roots.push(root)
  const skill = (relative: string, name = path.basename(relative)) => {
    const dir = path.join(root, relative)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture skill for public tests.\n---\n# Fixture\n`)
    return dir
  }
  for (const kind of ["authored", "manual", "managed", "drafts", "work"]) fs.mkdirSync(path.join(root, kind))
  skill("authored/alpha"); skill("manual/beta"); skill("managed/gamma"); skill("drafts/draft")
  const data: any = {
    version: 1,
    stateRoot: path.join(root, "state"),
    sources: Object.fromEntries(["authored", "manual", "managed"].map((origin) => [origin, {
      origin,
      owner: origin === "managed" ? "npx-skills" : "user",
      root: path.join(root, origin),
      ...(origin === "authored" ? { draftRoot: path.join(root, "drafts") } : {})
    }])),
    bindings: {},
    base: ["alpha", "beta"],
    profiles: { dev: { purpose: "Develop deliberately", cwd: path.join(root, "work"), add: ["gamma"], exclude: ["beta"] } },
    targets: { pi: { executable: "pi", env: [] } }
  }
  const file = path.join(root, "profiles.json")
  const save = () => fs.writeFileSync(file, JSON.stringify(data, null, 2))
  save()
  const write = (relative: string, body: string) => fs.writeFileSync(path.join(root, relative), body)
  return { root, file, data, skill, save, write }
}

/** Test edge: run a domain Effect against the real Bun filesystem. */
export const run = <A, E>(effect: Effect.Effect<A, E, any>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(BunFileSystem.layer)) as Effect.Effect<A, E>)

/** Test edge: the typed failure (or "success"). */
export const failure = <A, E>(effect: Effect.Effect<A, E, any>): Promise<E | "success"> =>
  run(Effect.match(effect, { onFailure: (e) => e, onSuccess: () => "success" as const }))
