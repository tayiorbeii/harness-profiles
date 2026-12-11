// Compile the standalone hprof executable: `bun scripts/build.ts [--outfile <path>]` (default dist/hprof).
// HPROF_STANDALONE marks the artifact explicitly (see src/cli/selfInvocation.ts); runtime
// .env/bunfig autoloading is disabled so the invocation directory cannot alter the program.
import * as path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const at = process.argv.indexOf("--outfile")
const outfile = path.resolve(at > 0 && process.argv[at + 1] ? process.argv[at + 1]! : path.join(root, "dist", "hprof"))

const result = Bun.spawnSync([
  process.execPath, "build", path.join(root, "src", "main.ts"),
  "--compile",
  "--outfile", outfile,
  "--define", "HPROF_STANDALONE=true",
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig"
], { cwd: root, stdout: "inherit", stderr: "inherit" })
if (result.exitCode !== 0) process.exit(result.exitCode ?? 1)
console.log(outfile)
