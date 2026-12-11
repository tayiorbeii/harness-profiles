// Package the current program: `bun scripts/package.ts [--out <dir>]` (default dist/package).
// Produces hprof-<version>-<os>-<arch>/ with the compiled binary, NOTICES.md (licenses of the
// bundled dependencies and the Bun runtime notice), BUILD.json (program version, git commit,
// dirty flag, Bun version, exact dependency versions, binary sha256) and SHA256SUMS, plus a
// .tar.gz of that directory. Contents describe this program only, including its bundled
// assistant skill (printed by `hprof assistant-skill`); no user skills, credentials,
// manifests or user configuration are read or included.
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import pkg from "../package.json" with { type: "json" }

const root = path.resolve(import.meta.dir, "..")
const at = process.argv.indexOf("--out")
const outRoot = path.resolve(at > 0 && process.argv[at + 1] ? process.argv[at + 1]! : path.join(root, "dist", "package"))
const required = pkg.engines.bun
if (!Bun.semver.satisfies(Bun.version, required)) throw new Error(`package requires Bun ${required} (engines.bun); running ${Bun.version}`)

const git = (...args: Array<string>) => Bun.spawnSync(["git", ...args], { cwd: root }).stdout.toString().trim()
const commit = git("rev-parse", "HEAD")
const dirty = git("status", "--porcelain", "--untracked-files=no", "--", "src", "scripts", "skills/hprof", "package.json", "bun.lock") !== ""
const name = `hprof-${pkg.version}-${process.platform}-${process.arch}`
const dir = path.join(outRoot, name)
const archiveName = `${name}.tar.gz`
const archive = path.join(outRoot, archiveName)
// A relative archive name also works with GNU tar on Windows (drive colons look like remote hosts).
const tar = (args: string[]) => Bun.spawnSync(["tar", ...args], { cwd: outRoot, stdout: "pipe", stderr: "pipe" })
// Replace only this script's own previous output: a real directory holding exactly its files with
// its BUILD.json marker (and the archive next to it). Anything else at these paths is never deleted.
const OWN_FILES = new Set(["hprof", "hprof.exe", "NOTICES.md", "BUILD.json", "SHA256SUMS"])
const lstat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false })
const digestOf = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex")
/**
 * A previous output is proven by its own content, not by a name or marker field: exactly the files
 * this script writes, all regular, a BUILD.json whose binary record matches the binary, and a
 * SHA256SUMS that matches every file it lists (the exact text this script would write).
 */
const selfConsistent = (): boolean => {
  try {
    const entries = fs.readdirSync(dir).sort()
    if (!entries.every((entry) => OWN_FILES.has(entry) && !!lstat(path.join(dir, entry))?.isFile())) return false
    const build = JSON.parse(fs.readFileSync(path.join(dir, "BUILD.json"), "utf8"))
    const binaryName = build?.program === "hprof" ? build.binary?.file : undefined
    if (binaryName !== "hprof" && binaryName !== "hprof.exe") return false
    if (JSON.stringify(entries) !== JSON.stringify(["BUILD.json", "NOTICES.md", "SHA256SUMS", binaryName].sort())) return false
    if (build.binary.sha256 !== digestOf(path.join(dir, binaryName))) return false
    const sums = ["BUILD.json", "NOTICES.md", binaryName].map((f) => `${digestOf(path.join(dir, f))}  ${f}`).join("\n")
    return fs.readFileSync(path.join(dir, "SHA256SUMS"), "utf8") === `${sums}\n`
  } catch {
    return false
  }
}
const previousOutput = (): boolean => {
  const info = lstat(dir)
  if (!info) return false
  if (!info.isDirectory() || !selfConsistent()) throw new Error(`refusing to replace ${dir}: it is not a previous hprof package output; move it away first`)
  return true
}
const replacing = previousOutput()
const archiveInfo = lstat(archive)
/**
 * The previous archive holds exactly this (verified) package directory: the same entries, and each
 * member's bytes equal the verified file (read with `tar -xO`, nothing extracted to disk). Anything
 * else, or anything tar cannot read, is refused rather than guessed.
 */
const ownArchive = (): boolean => {
  const listed = tar(["-tzf", archiveName])
  if (listed.exitCode !== 0) return false
  const files = fs.readdirSync(dir).sort()
  const entries = listed.stdout.toString().split(/\r?\n/).filter(Boolean).map((e) => e.replace(/\/$/, "")).sort()
  if (JSON.stringify(entries) !== JSON.stringify([name, ...files.map((f) => `${name}/${f}`)].sort())) return false
  return files.every((file) => {
    const member = tar(["-xOzf", archiveName, `${name}/${file}`])
    return member.exitCode === 0 && Buffer.compare(Buffer.from(member.stdout), fs.readFileSync(path.join(dir, file))) === 0
  })
}
if (archiveInfo && !(replacing && archiveInfo.isFile() && ownArchive())) throw new Error(`refusing to replace ${archive}: it is not this script's previous archive; move it away first`)
if (replacing) {
  for (const entry of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, entry))
  fs.rmdirSync(dir)
  if (archiveInfo) fs.unlinkSync(archive)
}
fs.mkdirSync(dir, { recursive: true })

const binary = path.join(dir, process.platform === "win32" ? "hprof.exe" : "hprof")
const build = Bun.spawnSync([process.execPath, path.join(root, "scripts", "build.ts"), "--outfile", binary], { cwd: root, stdout: "inherit", stderr: "inherit" })
if (build.exitCode !== 0) process.exit(build.exitCode ?? 1)

// Runtime dependencies bundled into the binary (devDependencies that are compiled in, plus yaml).
const bundled = ["effect", "@effect/platform-bun", "@effect/platform-node-shared", "yaml", "ws"]
const versionOf = (dep: string) => JSON.parse(fs.readFileSync(path.join(root, "node_modules", dep, "package.json"), "utf8")).version as string
const present = bundled.filter((dep) => fs.existsSync(path.join(root, "node_modules", dep, "package.json")))
const notices = [
  `# Notices for hprof ${pkg.version}`,
  "",
  `This binary was compiled with Bun ${Bun.version} (\`bun build --compile\`) and embeds the Bun runtime. Bun is MIT-licensed and statically links third-party components under their own licenses; see https://bun.com/docs/project/licensing for the Bun ${Bun.version} notices.`,
  "",
  ...present.flatMap((dep) => {
    const dirOf = path.join(root, "node_modules", dep)
    const license = fs.readdirSync(dirOf).find((f) => /^licen[cs]e/i.test(f))
    return [`## ${dep} ${versionOf(dep)}`, "", license ? fs.readFileSync(path.join(dirOf, license), "utf8").trim() : "(no license file shipped in the package)", ""]
  }),
  "## T3 Code (pingdotgg/t3code, embedded Pi supervision hook fixture)",
  "",
  "MIT License",
  "",
  "Copyright (c) 2026 T3 Tools Inc.",
  "",
  "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:",
  "",
  "The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.",
  "",
  "THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.",
  ""
].join("\n")
fs.writeFileSync(path.join(dir, "NOTICES.md"), `${notices}\n`)

const sha256 = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex")
const info = {
  program: "hprof",
  version: pkg.version,
  commit,
  dirty,
  platform: process.platform,
  arch: process.arch,
  bun: Bun.version,
  dependencies: Object.fromEntries(present.map((dep) => [dep, versionOf(dep)])),
  buildFlags: ["--compile", "--define HPROF_STANDALONE=true", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig"],
  binary: { file: path.basename(binary), sha256: sha256(binary), bytes: fs.statSync(binary).size }
}
fs.writeFileSync(path.join(dir, "BUILD.json"), `${JSON.stringify(info, null, 2)}\n`)
const sums = ["BUILD.json", "NOTICES.md", path.basename(binary)].map((f) => `${sha256(path.join(dir, f))}  ${f}`).join("\n")
fs.writeFileSync(path.join(dir, "SHA256SUMS"), `${sums}\n`)
const created = tar(["-czf", archiveName, name])
if (created.exitCode !== 0) {
  process.stderr.write(created.stderr)
  process.exit(created.exitCode ?? 1)
}
console.log(JSON.stringify({ dir, archive, archiveSha256: sha256(archive), commit, dirty }, null, 2))
