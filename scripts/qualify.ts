// Qualify the current program's artifacts: `bun scripts/qualify.ts [--linux]`.
// 1. Package the host binary (scripts/package.ts) and run the cold-artifact smoke on it.
// 2. With --linux: cross-compile linux-arm64 with the same pinned Bun and flags, then run the same
//    smoke inside the already-installed node:24-bookworm-slim image (no pull, no network, only a
//    dedicated read-only work dir mounted). A cross-build alone is not counted as a Linux pass.
// Receipts go to docs/implementation/effect-rewrite/artifacts/<platform>-<arch>.json.
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const receipts = path.join(root, "docs", "implementation", "effect-rewrite", "artifacts")
fs.mkdirSync(receipts, { recursive: true })
const run = (cmd: Array<string>, cwd = root) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" })
  return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
const sha = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex")
const git = (...args: Array<string>) => run(["git", ...args]).stdout.trim()
const identity = { commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--untracked-files=no", "--", "src", "scripts", "package.json", "bun.lock") !== "", bun: Bun.version }

const work = fs.mkdtempSync(path.join(os.tmpdir(), "hprof-qualify-"))
const packaged = run([process.execPath, "scripts/package.ts", "--out", work])
if (packaged.code !== 0) throw new Error(`package failed: ${packaged.stderr}`)
const pkgInfo = JSON.parse(packaged.stdout.slice(packaged.stdout.indexOf("{")))
const hostBinary = path.join(pkgInfo.dir, process.platform === "win32" ? "hprof.exe" : "hprof")
const hostSmoke = run(["node", "scripts/artifact-smoke.mjs", hostBinary])
const hostReceipt = { ...identity, build: JSON.parse(fs.readFileSync(path.join(pkgInfo.dir, "BUILD.json"), "utf8")), archiveSha256: pkgInfo.archiveSha256, execution: `${process.platform} ${process.arch} host`, smoke: JSON.parse(hostSmoke.stdout) }
fs.writeFileSync(path.join(receipts, `${process.platform}-${process.arch}.json`), `${JSON.stringify(hostReceipt, null, 2)}\n`)
console.log(`${process.platform}-${process.arch}: ${hostReceipt.smoke.passed ? "passed" : "FAILED"}`)

if (process.argv.includes("--linux")) {
  // Colima shares $HOME only. A fresh mkdtemp dir of our own: never a fixed path that may hold user data.
  fs.mkdirSync(path.join(os.homedir(), ".cache"), { recursive: true })
  const dir = fs.mkdtempSync(path.join(os.homedir(), ".cache", "hprof-qualify-linux-"))
  const binary = path.join(dir, "hprof")
  const build = run([process.execPath, "build", "src/main.ts", "--compile", "--target=bun-linux-arm64", "--outfile", binary, "--define", "HPROF_STANDALONE=true", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig"])
  if (build.code !== 0) throw new Error(`linux build failed: ${build.stderr}`)
  fs.copyFileSync(path.join(root, "scripts", "artifact-smoke.mjs"), path.join(dir, "artifact-smoke.mjs"))
  const image = "node:24-bookworm-slim"
  const imageId = run(["docker", "image", "inspect", image, "--format", "{{.Id}}"]).stdout.trim()
  const smoke = run(["docker", "run", "--rm", "--network", "none", "--pull", "never", "-v", `${dir}:/work:ro`, image, "node", "/work/artifact-smoke.mjs", "/work/hprof"])
  const receipt = {
    ...identity,
    target: "bun-linux-arm64 (cross-compiled with the pinned Bun; Bun fetched its official linux-aarch64 runtime for this version)",
    binarySha256: sha(binary),
    execution: `docker ${image} ${imageId} via local Colima (Linux arm64 VM), --network none, --pull never, read-only work dir only`,
    smoke: smoke.stdout.trim() ? JSON.parse(smoke.stdout) : { passed: false, error: smoke.stderr.slice(0, 2000) }
  }
  fs.writeFileSync(path.join(receipts, "linux-arm64.json"), `${JSON.stringify(receipt, null, 2)}\n`)
  console.log(`linux-arm64: ${receipt.smoke.passed ? "passed" : "FAILED"}`)
  fs.rmSync(dir, { recursive: true, force: true })
}
fs.rmSync(work, { recursive: true, force: true })
