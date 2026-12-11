/** Local Git conveniences, not a sync daemon or skill installer. Git retains
 * ownership of history and hooks. No remote operations are implemented. */
import { Effect, FileSystem, Stream } from "effect"
import { isPlatformError } from "effect/PlatformError"
import { ChildProcess } from "effect/process"
import * as os from "node:os"
import { createHash } from "node:crypto"
import * as path from "node:path"
import { splitManifest } from "../domain/bindings.ts"
import { fromPlatformError } from "../domain/errors.ts"
import { loadManifest } from "../domain/manifest.ts"
import { inside, isSafeBindingPath } from "../domain/paths.ts"
import { approved, commitChanges, fail, jsonText, previewId, readJson, type Change } from "./files.ts"
import { validatePortable } from "./portable.ts"

const ignore = "# hprof: machine-local and runtime state\n*.local.json\n*.hprof-transaction.json\n*.hprof-*.next\n.env\n.env.*\nauth.json\nmodels.json\nsessions/\nstate/\nnode_modules/\n"

export const git = (directory: string, args: ReadonlyArray<string>, hooks = false) => Effect.scoped(Effect.gen(function*() {
  // Never inherit another worktree's index/work-tree selection. Ordinary Git config/hooks remain intact.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
  const child = yield* ChildProcess.make("git", ["--no-optional-locks", "-C", directory, ...args], {
    env, extendEnv: false, shell: false, stdin: "ignore", stdout: "pipe", stderr: hooks ? "inherit" : "ignore"
  })
  const [chunks, code] = yield* Effect.all([Stream.runCollect(child.stdout), child.exitCode], { concurrency: "unbounded" })
  return { code: Number(code), text: chunks.map((chunk) => new TextDecoder().decode(chunk)).join("") }
})).pipe(Effect.mapError(() => fail("GIT_FAILED", "local Git operation failed; no hooks were bypassed")))

export const previewRepository = Effect.fnUntraced(function*(file: string, directory: string) {
  const fs = yield* FileSystem.FileSystem
  const manifest = yield* loadManifest(file)
  const root = path.resolve(directory)
  const data = splitManifest(manifest.data, os.hostname()).portable as any
  for (const [id, source] of Object.entries(manifest.data.sources)) {
    const relative = path.relative(root, source.root).split(path.sep).join("/")
    if (inside(root, source.root) && isSafeBindingPath(relative)) data.sources[id].repositoryPath = relative
  }
  yield* validatePortable(data, true)
  const config = path.join(root, "profiles.json")
  const before = (yield* fs.exists(config)) ? (yield* readJson(config)).text : null
  if (before !== null && jsonText(JSON.parse(before)) !== jsonText(data)) return yield* fail("REPO_CONFIG_EXISTS", "repository already has a different profiles.json; edit it through configure instead")
  const ignoreFile = path.join(root, ".gitignore")
  const oldIgnore = (yield* fs.exists(ignoreFile)) ? yield* fs.readFileString(ignoreFile) : null
  const nextIgnore = oldIgnore?.includes(ignore) ? oldIgnore : `${oldIgnore ?? ""}${oldIgnore?.endsWith("\n") || oldIgnore === null ? "" : "\n"}${ignore}`
  const changes: Array<Change> = [{ file: config, before, after: before ?? jsonText(data) }, { file: ignoreFile, before: oldIgnore, after: nextIgnore }]
  const report = { from: manifest.file, directory: root, changes, portable: data,
    preserved: "Existing files, source skills and installer ownership. No skill is copied, acquired, committed or published.",
    next: "Use setup on this repository to propose local bindings, then register it. This versions selections, not external skill bytes." }
  return { ...report, previewId: previewId({ ...report, fingerprint: manifest.fingerprint, bindings: manifest.bindings?.fingerprint }) }
}, Effect.mapError((e) => isPlatformError(e) ? fromPlatformError(e) : e))

export const applyRepository = Effect.fnUntraced(function*(preview: Effect.Success<ReturnType<typeof previewRepository>>, expected: string) {
  const fs = yield* FileSystem.FileSystem
  yield* approved(preview.previewId, expected)
  const fresh = yield* previewRepository(preview.from, preview.directory)
  yield* approved(fresh.previewId, expected)
  // Do not silently create a nested repository inside a different repository.
  let parent = path.dirname(fresh.directory)
  while (parent !== path.dirname(parent)) {
    if (yield* fs.exists(path.join(parent, ".git"))) return yield* fail("REPO_NESTED", "choose the existing repository root or a directory outside it")
    parent = path.dirname(parent)
  }
  yield* fs.makeDirectory(fresh.directory, { recursive: true })
  yield* commitChanges(path.join(fresh.directory, "profiles.json"), fresh.changes)
  const result = yield* git(fresh.directory, ["init"])
  if (result.code !== 0) return yield* fail("GIT_FAILED", "git init failed; configuration files remain available; nothing was published")
  return { directory: fresh.directory, manifest: path.join(fresh.directory, "profiles.json"), initialized: true, committed: false, published: false }
}, Effect.mapError((e) => isPlatformError(e) ? fromPlatformError(e) : e))

export const previewCheckpoint = Effect.fnUntraced(function*(directory: string, includes: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.realPath(path.resolve(directory))
  // Git for Windows spells absolute paths with slashes. Ask Git whether the
  // directory is in a worktree and has no path prefix instead of comparing paths.
  const location = yield* git(root, ["rev-parse", "--is-inside-work-tree", "--show-prefix"])
  if (location.code !== 0 || location.text.replaceAll("\r\n", "\n") !== "true\n\n") {
    return yield* fail("REPO_NOT_ROOT", "checkpoint requires the configuration repository root")
  }
  const staged = yield* git(root, ["diff", "--cached", "--name-only", "-z"])
  if (staged.code || staged.text) return yield* fail("REPO_INDEX_NOT_EMPTY", "existing staged changes must be committed or unstaged by their owner; hprof will not use that index")
  const config = (yield* readJson(path.join(root, "profiles.json"))).data
  yield* validatePortable(config, true)
  const paths = [...new Set(["profiles.json", ".gitignore", ...includes])].sort()
  const files = []
  for (const relative of paths) {
    if (!isSafeBindingPath(relative) || relative.split("/").some((part) => /^(?:\.git|\.env(?:\..*)?|auth\.json|models\.json|sessions|state|node_modules)$/.test(part)) || relative.endsWith(".local.json")) {
      return yield* fail("REPO_UNSAFE_FILE", "checkpoint excludes credentials, local bindings and runtime files")
    }
    const full = path.join(root, relative)
    if ((yield* fs.lstat(full)).type !== "File" || (yield* fs.realPath(full)) !== full) return yield* fail("REPO_UNSAFE_FILE", "checkpoint includes only real files inside this repository")
    if (!["profiles.json", ".gitignore"].includes(relative) && !Object.values(config.sources ?? {}).some((s: any) =>
      s.owner === "user" && s.origin !== "managed" && typeof s.repositoryPath === "string" && isSafeBindingPath(s.repositoryPath) && inside(path.join(root, s.repositoryPath), full))) {
      return yield* fail("REPO_UNOWNED_FILE", "extra checkpoint files must be explicitly included under a user-owned repository skill source")
    }
    const bytes = yield* fs.readFile(full)
    const contents = bytes.length <= 32_768 && !bytes.includes(0)
      ? yield* Effect.try(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes)).pipe(Effect.orElseSucceed(() => null)) : null
    files.push({ path: relative, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, contents })
  }
  const head = yield* git(root, ["rev-parse", "--verify", "HEAD"])
  const report = { directory: root, files, head: head.code === 0 ? head.text.trim() : null, published: false }
  return { ...report, previewId: previewId(report) }
}, Effect.mapError((e) => isPlatformError(e) ? fromPlatformError(e) : e))

export const applyCheckpoint = Effect.fnUntraced(function*(preview: Effect.Success<ReturnType<typeof previewCheckpoint>>, expected: string, message: string) {
  yield* approved(preview.previewId, expected)
  const fresh = yield* previewCheckpoint(preview.directory, preview.files.map((f) => f.path))
  yield* approved(fresh.previewId, expected)
  if (!message.trim() || /[\r\n\0]/.test(message)) return yield* fail("GIT_MESSAGE_INVALID", "provide a nonempty single-line commit message")
  const paths = fresh.files.map((f) => f.path)
  if ((yield* git(fresh.directory, ["add", "--", ...paths])).code) return yield* fail("GIT_FAILED", "git add failed; inspect the index before retrying")
  const diff = yield* git(fresh.directory, ["diff", "--cached", "--name-only", "-z"])
  if (!diff.text) return { unchanged: true, published: false }
  if (diff.text.split("\0").filter(Boolean).some((p) => !paths.includes(p))) return yield* fail("REPO_INDEX_CHANGED", "another writer staged changes; checkpoint stopped before commit")
  const committed = yield* git(fresh.directory, ["commit", "-m", message], true)
  if (committed.code) return yield* fail("GIT_COMMIT_FAILED", "Git commit or a normal hook failed; inspect the index and retry explicitly (nothing pushed)")
  const head = yield* git(fresh.directory, ["rev-parse", "HEAD"])
  if (head.code) return yield* fail("GIT_FAILED", "commit completed but HEAD verification failed")
  return { commit: head.text.trim(), paths, published: false }
})
