// Fails unless the executing Bun satisfies engines.bun in package.json.
import pkg from "../package.json" with { type: "json" }

const required = pkg.engines.bun
if (!Bun.semver.satisfies(Bun.version, required)) {
  console.error(`hprof: Bun ${required} required (engines.bun); running ${Bun.version}`)
  process.exit(1)
}
console.log(`bun ${Bun.version} satisfies ${required}`)
