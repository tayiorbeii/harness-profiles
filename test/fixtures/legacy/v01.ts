// Test-only reference implementation for compatibility and differential checks.
// Bundled with the suite: no Git history, extraction, tar executable or runtime copies.
// Missing fixtures/dependencies fail the suite rather than silently skipping it.
import * as fs from "node:fs"
import * as path from "node:path"
import { pathToFileURL } from "node:url"

export interface V01 {
  readonly root: string
  readonly bin: string
  readonly indexUrl: string
}

export const v01 = (): V01 => {
  const root = path.join(import.meta.dir, "reference")
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"))
  const installed = path.resolve(import.meta.dir, "../../../node_modules/yaml/package.json")
  const pinned = lock.packages["node_modules/yaml"].version
  const actual = JSON.parse(fs.readFileSync(installed, "utf8")).version
  if (actual !== pinned) throw new Error(`reference fixture requires yaml ${pinned}; installed ${actual}`)
  const bin = path.join(root, "bin/hprof.js")
  const index = path.join(root, "src/index.js")
  fs.accessSync(bin)
  fs.accessSync(index)
  return { root, bin, indexUrl: pathToFileURL(index).href }
}
