/**
 * Persistent native-session ownership for the T3 adapter (decision D03,
 * acceptance A10-A12/A15-A18/A26), as ONE generated JavaScript module used by
 * both sides of an invocation:
 *
 * - the Node SDK session host (`native/pi/session-host.ts`) loads it as its
 *   session policy: it is the only writer of native transcripts, so it holds
 *   the leases, under its own pid and creation identity;
 * - the hprof parent loads the same file from its invocation directory to
 *   recover verifiably dead invocation roots before a launch and, after it has
 *   reaped its host, to release exactly that host's leases.
 *
 * State under `STATE_ROOT/integrations/t3/profiles/PROFILE/VARIANT/`:
 *
 * - `sessions/NAME.jsonl`: persistent native transcripts, written only by Pi.
 *   Never a cleanup target.
 * - `session-owners/NAME.jsonl.json`: persistent nonsecret owner record
 *   {profile, variant, cwd, parent, creating invocation}. A transcript is
 *   OWNED only when this record exists; a file without one (legacy, foreign,
 *   or mid-creation) is never activated.
 * - `session-owners/NAME.jsonl.lease`: the exclusive live-writer lease
 *   {token, pid, host, process start time, invocation}.
 * - `invocations/ID/`: disposable private state with `owner.json` (hprof) and
 *   `host.json` (its session host).
 *
 * Protocol (checked by the bounded model in test/effect/t3-ownership-model):
 *
 * - Every record is published atomically and exclusively: written to a unique
 *   temporary name, then hard-linked into place (link fails if the name
 *   exists), so a reader never sees a partial record.
 * - Resume (open/switch/setSessionFile): canonical store containment, a
 *   regular single-link file (or an owned path not yet written), an owner
 *   record for this profile/variant and caller cwd, then the lease, then the
 *   transcript header cwd. All before Pi opens the file.
 * - A path Pi generates (new session, branch, fork target): lease FIRST, then
 *   the owner record, before Pi's next write through this host. Pi writes a
 *   fork/branch target inside the call that generates it; until the record
 *   exists that file is unowned and cannot be activated by anyone else.
 * - A lease record that is not exactly this protocol's lease for that session
 *   (version, kind, session, owner tokens) blocks and is never deleted, by
 *   acquire or by parent release. Resume revalidates a path even while this
 *   writer already holds its lease.
 * - A lease held by a live (or unknown, or other-host) owner blocks. A
 *   verifiably dead same-host owner (ESRCH, or a reused pid whose start time
 *   differs) is taken over the owned-view way: exclusive takeover gate,
 *   re-read the lease byte-identical, unlink, exclusive create (an ordinary
 *   acquirer may win; then we fail closed), release the gate. A leftover gate
 *   fails closed. Nothing is ever signalled; `kill(pid, 0)` is a probe.
 * - Release unlinks a lease only while it still carries our token.
 */

import { spawnSync } from "node:child_process"
import * as path from "node:path"

export const T3_OWNERSHIP_MODULE = "hprof-t3-ownership.mjs"
export const T3_SESSION_RECORD_KIND = "hprof-t3-session"
export const T3_SESSION_LEASE_KIND = "hprof-t3-session-lease"

/** Options the host passes to `createSessionPolicy` (nonsecret; written in the host config). */
export interface T3OwnershipOptions {
  readonly sessionsDir: string
  readonly ownersDir: string
  readonly profile: string
  readonly variant: string
  /** Caller cwd (canonical). Resume requires it; new and forked sessions record it. */
  readonly cwd: string
  readonly invocation: string
  /**
   * claude-bridge only: the current nonsecret Bridge context stamp (`bridge-context.ts`). Generated
   * paths are recorded with it; an existing session is accepted only with an identical stamp (D07:
   * changed or absent context is refused with a new-session instruction, nothing rebuilt).
   */
  readonly context?: Readonly<Record<string, unknown>>
}

/** `STATE_ROOT/integrations/t3/profiles/PROFILE/VARIANT/...` segments under the state root. */
export const t3StateSegments = (profile: string, variant: string) => {
  const base = ["integrations", "t3", "profiles", profile, variant]
  return { sessions: [...base, "sessions"], owners: [...base, "session-owners"], invocations: [...base, "invocations"] }
}
export const t3StatePath = (stateRoot: string, segments: ReadonlyArray<string>) => path.join(stateRoot, ...segments)

/**
 * Creation identity for the parent's own owner record: the same `ps` start
 * time the generated module's `processIdentity` reports (a test pins that).
 */
export const processStartIdentity = (pid: number): string | null => {
  const run = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { LC_ALL: "C", PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "ignore"], timeout: 5000 })
  const out = run.status === 0 ? run.stdout.trim() : ""
  return out === "" ? null : out
}

/** The parent-side surface of the generated module (loaded from the invocation host directory). */
export interface T3OwnershipModule {
  readonly processIdentity: (pid: number) => string | null
  readonly ownerState: (record: unknown) => "alive" | "dead" | "unknown" | "foreign"
  readonly releaseInvocationLeases: (ownersDir: string, invocation: string, pid: number) => ReadonlyArray<string>
  readonly recoverInvocations: (invocationsDir: string, except: string) => ReadonlyArray<string>
}

export const t3OwnershipSource = String.raw`// Generated by hprof. Do not edit: T3 adapter persistent-session ownership protocol.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, linkSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

export const SESSION_REFUSED = "HPROF_SESSION_REFUSED";
export const SESSION_BUSY = "HPROF_SESSION_BUSY";
export const SESSION_OWNER_UNKNOWN = "HPROF_SESSION_OWNER_UNKNOWN";
export const CONTEXT_ABSENT = "T3_BRIDGE_CONTEXT_ABSENT";
export const CONTEXT_CHANGED = "T3_BRIDGE_CONTEXT_CHANGED";
export const RECORD_KIND = "hprof-t3-session";
export const LEASE_KIND = "hprof-t3-session-lease";
const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.jsonl$/;
const INVOCATION_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const coded = (code, message) => Object.assign(new Error(code + ": " + message), { code });

/** Creation identity of a process: its start time as ps reports it, or null when unavailable. */
export function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  try {
    const out = execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { LC_ALL: "C", PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
    return out === "" ? null : out;
  } catch { return null; }
}

const probe = (pid) => {
  try { process.kill(pid, 0); return "alive"; } catch (error) { return error && error.code === "ESRCH" ? "dead" : "unknown"; }
};

/**
 * alive | dead | unknown | foreign for an owner record {pid, host, started}.
 * dead only when verifiable: no such pid, or the pid now belongs to a process
 * with a different start time. Anything unverifiable is unknown.
 */
export function ownerState(record, localHost = hostname()) {
  if (!record || typeof record !== "object" || typeof record.host !== "string" || !Number.isSafeInteger(record.pid) || record.pid < 1) return "unknown";
  if (record.host !== localHost) return "foreign";
  const first = probe(record.pid);
  if (first !== "alive") return first;
  if (typeof record.started !== "string") return "unknown";
  const current = processIdentity(record.pid);
  if (current === null) return probe(record.pid) === "dead" ? "dead" : "unknown";
  return current === record.started ? "alive" : "dead";
}

const readText = (file) => {
  try { return readFileSync(file, "utf8"); } catch (error) { if (error && error.code === "ENOENT") return null; throw error; }
};
const parse = (text) => { try { return text === null ? null : JSON.parse(text); } catch { return null; } };

/** Atomic exclusive publish: complete content or nothing; EEXIST when the name exists. */
export function publish(file, value) {
  const temporary = join(dirname(file), "." + basename(file) + "." + randomUUID() + ".tmp");
  writeFileSync(temporary, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
  try { linkSync(temporary, file); } finally { try { unlinkSync(temporary); } catch {} }
}

const unlinkIfToken = (file, token) => {
  const text = readText(file);
  if (text !== null && parse(text) && parse(text).token === token) { try { unlinkSync(file); } catch {} }
};

/**
 * A lease record this protocol wrote for session NAME: exact version, kind,
 * session and nonempty owner tokens. Anything else (another format, kind,
 * version or session) is not hprof's to recover or delete, whatever its pid.
 */
export function isSessionLease(record, name) {
  return !!record && typeof record === "object" && record.version === 1 && record.kind === LEASE_KIND && record.session === name
    && typeof record.token === "string" && record.token !== "" && typeof record.invocation === "string" && record.invocation !== ""
    && typeof record.host === "string" && Number.isSafeInteger(record.pid) && record.pid > 0
    && (record.started === null || typeof record.started === "string");
}

/** Real directory (not a link) at its canonical path; refuses anything else. */
const realDirectory = (dir, what) => {
  const entry = lstatSync(dir, { throwIfNoEntry: false });
  if (!entry || !entry.isDirectory()) throw coded(SESSION_REFUSED, what + " is not a real directory");
  const real = realpathSync(dir);
  if (real !== dir) throw coded(SESSION_REFUSED, what + " must be a canonical path");
  return real;
};

/**
 * Remove the byte-identical dead lease and publish ours, serialized on the
 * takeover gate. Returns true when ours is published.
 */
const takeover = (lease, observed, mine) => {
  const gate = lease + ".takeover";
  try { publish(gate, { ...mine, kind: "hprof-t3-session-takeover" }); } catch (error) {
    if (error && error.code === "EEXIST") throw coded(SESSION_OWNER_UNKNOWN, "a lease takeover gate is held; an interrupted takeover needs inspection with every writer stopped");
    throw error;
  }
  try {
    if (readText(lease) !== observed) throw coded(SESSION_BUSY, "the session lease changed during recovery; retry");
    unlinkSync(lease);
    try { publish(lease, mine); } catch (error) {
      if (error && error.code === "EEXIST") throw coded(SESSION_BUSY, "another process acquired the session during recovery");
      throw error;
    }
  } finally { unlinkIfToken(gate, mine.token); }
};

/** The session policy for one SDK host process: { name, checkSessionFile, checkSessionDir, adoptSessionFile, releaseSessionFile, isHeld, dispose }. */
export function createSessionPolicy(options) {
  const sessions = realDirectory(options.sessionsDir, "the session store");
  const owners = realDirectory(options.ownersDir, "the session owner store");
  const { profile, variant, cwd, invocation } = options;
  const context = options.context === undefined ? undefined : JSON.parse(JSON.stringify(options.context));
  const self = { pid: process.pid, host: hostname(), started: processIdentity(process.pid), token: randomUUID() };
  const held = new Set();
  const refuse = (code, message) => { throw coded(code, message); };

  const nameOf = (file, operation) => {
    if (typeof file !== "string" || !isAbsolute(file)) refuse(SESSION_REFUSED, operation + " refused: session paths must be absolute");
    const name = basename(file);
    if (!SESSION_NAME.test(name)) refuse(SESSION_REFUSED, operation + " refused: not an owned session file name");
    let parent;
    try { parent = realpathSync(dirname(file)); } catch { refuse(SESSION_REFUSED, operation + " refused: outside this profile/variant session store"); }
    if (parent !== sessions) refuse(SESSION_REFUSED, operation + " refused: outside this profile/variant session store");
    return name;
  };
  const pathOf = (name) => join(sessions, name);
  /** absent | regular; links, directories, devices and multiply linked files are refused. */
  const fileState = (name, operation) => {
    const entry = lstatSync(pathOf(name), { throwIfNoEntry: false });
    if (!entry) return "absent";
    if (!entry.isFile() || entry.nlink !== 1) refuse(SESSION_REFUSED, operation + " refused: not a regular single-link session file");
    return "regular";
  };
  const recordOf = (name) => parse(readText(join(owners, name + ".json")));
  const requireRecord = (name, operation, sameCwd) => {
    const record = recordOf(name);
    if (!record || record.version !== 1 || record.kind !== RECORD_KIND || record.session !== name) refuse(SESSION_REFUSED, operation + " refused: not an hprof-owned session (unknown or legacy transcript)");
    if (record.profile !== profile || record.variant !== variant) refuse(SESSION_REFUSED, operation + " refused: the session belongs to another profile or variant");
    if (sameCwd && record.cwd !== cwd) refuse(SESSION_REFUSED, operation + " refused: the session belongs to another working directory; fork it instead");
    if (context !== undefined) {
      const fresh = "; start a new " + profile + "/" + variant + " session (this release does not continue a Claude Bridge session across a context change) and nothing was opened";
      const stored = record.context;
      if (!stored || typeof stored !== "object" || !stored.components) refuse(CONTEXT_ABSENT, operation + " refused: the session has no hprof Claude Bridge context stamp" + fresh);
      if (JSON.stringify(stored) !== JSON.stringify(context)) {
        const changed = Object.keys(context.components).filter((k) => stored.components[k] !== context.components[k]);
        refuse(CONTEXT_CHANGED, operation + " refused: the Claude Bridge context changed (" + (changed.join(", ") || "identity") + ")" + fresh);
      }
    }
    return record;
  };
  /** Bounded read of the first transcript line of an owned, leased file. */
  const headerCwd = (name) => {
    const fd = openSync(pathOf(name), "r");
    try {
      const buffer = Buffer.alloc(65536);
      const read = readSync(fd, buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, read).toString("utf8");
      const end = text.indexOf("\n");
      const header = parse(end < 0 ? text : text.slice(0, end));
      return header && header.type === "session" && typeof header.cwd === "string" ? header.cwd : null;
    } finally { closeSync(fd); }
  };
  const leaseFile = (name) => join(owners, name + ".lease");
  const acquire = (name, operation) => {
    if (held.has(name)) return false;
    const lease = leaseFile(name);
    const mine = { version: 1, kind: LEASE_KIND, session: name, invocation, token: self.token, pid: self.pid, host: self.host, started: self.started };
    try { publish(lease, mine); held.add(name); return true; } catch (error) { if (!error || error.code !== "EEXIST") throw error; }
    const observed = readText(lease);
    if (observed === null) refuse(SESSION_BUSY, operation + " refused: the session lease changed; retry");
    const record = parse(observed);
    // Ownership is never inferred from pid/host alone: an unknown or foreign record blocks and stays.
    if (!isSessionLease(record, name)) refuse(SESSION_OWNER_UNKNOWN, operation + " refused: the session lease is not an hprof lease for this session and is not recovered");
    const state = ownerState(record, self.host);
    if (state === "alive") refuse(SESSION_BUSY, operation + " refused: another live process is writing this session");
    if (state !== "dead") refuse(SESSION_OWNER_UNKNOWN, operation + " refused: the session owner is " + state + " and is not recovered");
    takeover(lease, observed, mine);
    held.add(name);
    return true;
  };
  const release = (name) => {
    if (!held.delete(name)) return;
    unlinkIfToken(leaseFile(name), self.token);
  };
  /** Validate an existing owned session for this cwd, lease it, then verify its header cwd. */
  const activate = (name, operation) => {
    const state = fileState(name, operation);
    requireRecord(name, operation, true);
    const acquired = acquire(name, operation);
    try {
      if (state === "regular" && fileState(name, operation) === "regular" && headerCwd(name) !== cwd) refuse(SESSION_REFUSED, operation + " refused: the transcript header names another working directory");
    } catch (error) { if (acquired) release(name); throw error; }
    return pathOf(name);
  };

  return {
    name: "hprof-t3-owned-store",
    checkSessionDir(dir) {
      let real;
      try { real = realpathSync(dir); } catch { refuse(SESSION_REFUSED, "the session directory is not this profile/variant store"); }
      if (real !== sessions) refuse(SESSION_REFUSED, "the session directory is not this profile/variant store");
      return sessions;
    },
    /** open | switch | resume | set-session-file: validate + lease; fork-source/fork: validate only. */
    checkSessionFile(file, operation) {
      const name = nameOf(file, operation);
      if (operation === "fork-source") {
        if (fileState(name, operation) !== "regular") refuse(SESSION_REFUSED, operation + " refused: the fork source does not exist");
        requireRecord(name, operation, false);
        return pathOf(name);
      }
      // A held lease is not a validation bypass: the path is re-checked (regular single-link file,
      // owner record, header cwd) at every transition before Pi reads it.
      if (operation === "fork") {
        fileState(name, operation);
        requireRecord(name, operation, true);
        return pathOf(name);
      }
      return activate(name, operation);
    },
    /** A path Pi generated for this writer (new/branch/fork target): lease, then owner record. */
    adoptSessionFile(file, operation, details = {}) {
      const name = nameOf(file, operation);
      if (held.has(name)) return pathOf(name);
      if (details.cwd !== undefined && details.cwd !== cwd) refuse(SESSION_REFUSED, operation + " refused: a new session must use the caller working directory");
      fileState(name, operation);
      if (recordOf(name) !== null) return activate(name, operation);
      acquire(name, operation);
      try {
        publish(join(owners, name + ".json"), {
          version: 1, kind: RECORD_KIND, session: name, profile, variant, cwd, invocation, operation,
          parent: typeof details.parent === "string" ? basename(details.parent) : null,
          createdAt: new Date().toISOString(),
          ...(context !== undefined ? { context } : {}),
        });
      } catch (error) {
        release(name);
        if (error && error.code === "EEXIST") refuse(SESSION_REFUSED, operation + " refused: an owner record appeared for a newly generated session");
        throw error;
      }
      return pathOf(name);
    },
    releaseSessionFile(file) {
      if (typeof file !== "string") return;
      const name = basename(file);
      try { if (realpathSync(dirname(file)) !== sessions) return; } catch { return; }
      release(name);
    },
    isHeld(file) {
      if (typeof file !== "string") return false;
      try { return realpathSync(dirname(file)) === sessions && held.has(basename(file)); } catch { return false; }
    },
    held() { return [...held]; },
    dispose() { for (const name of [...held]) release(name); },
  };
}

/**
 * Parent side, after its host was reaped: release leases that carry this
 * invocation id and the reaped host pid, under the takeover gate and only if
 * still byte-identical. Returns released session names.
 */
export function releaseInvocationLeases(ownersDir, invocation, pid) {
  const released = [];
  const token = randomUUID();
  let names;
  try { names = readdirSync(ownersDir); } catch { return released; }
  for (const entry of names) {
    if (!entry.endsWith(".jsonl.lease")) continue;
    const lease = join(ownersDir, entry);
    const observed = readText(lease);
    const record = parse(observed);
    if (!isSessionLease(record, entry.slice(0, -".lease".length)) || record.invocation !== invocation || record.pid !== pid) continue;
    const gate = lease + ".takeover";
    try { publish(gate, { version: 1, kind: "hprof-t3-session-takeover", token, pid: process.pid, host: hostname(), started: null }); } catch { continue; }
    try {
      if (readText(lease) === observed) { unlinkSync(lease); released.push(record.session); }
    } finally { unlinkIfToken(gate, token); }
  }
  return released;
}

/**
 * Parent side, before a launch: remove disposable invocation roots whose hprof
 * owner AND recorded session host are verifiably dead on this host. Roots with
 * a live, unknown or foreign owner, or without a readable host record, are
 * retained. Never touches sessions or session owners. Returns removed ids.
 */
export function recoverInvocations(invocationsDir, except) {
  const removed = [];
  const localHost = hostname();
  let names;
  try { names = readdirSync(invocationsDir); } catch { return removed; }
  for (const name of names) {
    if (name === except || !INVOCATION_NAME.test(name)) continue;
    const root = join(invocationsDir, name);
    const entry = lstatSync(root, { throwIfNoEntry: false });
    if (!entry || !entry.isDirectory()) continue;
    const owner = parse(readText(join(root, "owner.json")));
    if (!owner || owner.kind !== "hprof-t3-invocation" || ownerState(owner, localHost) !== "dead") continue;
    const host = parse(readText(join(root, "host.json")));
    if (!host || host.kind !== "hprof-t3-session-host" || ownerState(host, localHost) !== "dead") continue;
    rmSync(root, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}
`
