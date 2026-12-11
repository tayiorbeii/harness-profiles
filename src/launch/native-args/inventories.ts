/** Registry of native argument inventories, one per launchable harness. */
import type { AgentId } from "../../domain/manifest.ts"
import { claudeInventory } from "./claude.ts"
import { codexInventory } from "./codex.ts"
import { ompInventory } from "./omp.ts"
import { piInventory } from "./pi.ts"
import type { NativeArgInventory } from "./types.ts"

export const INVENTORIES: Partial<Record<AgentId, NativeArgInventory>> = {
  pi: piInventory,
  claude: claudeInventory,
  codex: codexInventory,
  omp: ompInventory
}

export const inventoryFor = (agent: AgentId): NativeArgInventory | undefined => INVENTORIES[agent]
