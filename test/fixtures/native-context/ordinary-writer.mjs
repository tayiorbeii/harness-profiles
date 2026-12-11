// Ordinary-session writer twin: the installed Pi FileAuthStorageBackend with its DEFAULT path
// (PI_CODING_AGENT_DIR/auth.json), exactly as an ordinary `pi` on that agent dir resolves it.
// Holds the lock, signals <sig>/A-locked, waits up to HPROF_A_WAIT_MS for <sig>/B-done, then
// writes its (possibly stale) snapshot plus key "a". Prints {sawBDoneWhileLocked}.
//   node ordinary-writer.mjs <piPackageRoot> <sigDir>
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [pkg, sig] = process.argv.slice(2);
const { FileAuthStorageBackend } = await import(pathToFileURL(join(pkg, "dist/core/auth-storage.js")).href);
const waitFor = async (p, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (existsSync(p)) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };
let saw = false;
await new FileAuthStorageBackend().withLockAsync(async (current) => {
  const snapshot = current ? JSON.parse(current) : {};
  writeFileSync(join(sig, "A-locked"), "1");
  saw = await waitFor(join(sig, "B-done"), Number(process.env.HPROF_A_WAIT_MS ?? 8000));
  return { result: undefined, next: JSON.stringify({ ...snapshot, a: { type: "api_key", key: "fake-a" } }, null, 2) };
});
process.stdout.write(JSON.stringify({ sawBDoneWhileLocked: saw }));
