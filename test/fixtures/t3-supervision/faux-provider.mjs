// Test-only provider extension: a scripted no-network model (pi-ai's public faux core) that emits
// the tool calls listed in $T3SUP_SCRIPT, one assistant message per step.
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { readFileSync } from "node:fs";

export default function (pi) {
  const core = createFauxCore({ api: "t3sup-faux", provider: "fakeprov", models: [{ id: "fake-model" }] });
  const script = JSON.parse(readFileSync(process.env.T3SUP_SCRIPT, "utf8"));
  core.setResponses(script.map((step) => step.tools
    ? fauxAssistantMessage(step.tools.map((t, i) => fauxToolCall(t.name, t.args, { id: "call-" + i })), { stopReason: "toolUse" })
    : fauxAssistantMessage(step.text)));
  pi.registerProvider("fakeprov", {
    baseUrl: "http://127.0.0.1:9", apiKey: "fake-not-a-key", api: "t3sup-faux", streamSimple: core.streamSimple,
    models: [{ id: "fake-model", name: "fake", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }],
  });
}
