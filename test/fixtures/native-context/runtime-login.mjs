// Host-side writer twin: Pi's PUBLIC ModelRuntime (the object the generated host builds) on
// the auth/models paths from a generated hprof-pi-host.json, persisting a fake API key through
// the public login API. Never contacts a provider (api_key login only prompts).
//   node runtime-login.mjs <hostConfigJson> [authDirOverride]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [configFile, override] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configFile, "utf-8"));
const dir = override ?? config.baseAgentDir;
const pi = await import(pathToFileURL(join(config.piPackage, "dist/index.js")).href);
const runtime = await pi.ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json"), modelsStorePath: join(config.privateAgentDir, "models-store.json"), refreshOnCreate: false });
await runtime.login("openai", "api_key", { prompt: async () => "fake-key-host" });
