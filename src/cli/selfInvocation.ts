/**
 * How to invoke this same hprof program again (instructions, harness
 * descriptors). The mode is fixed at build time, never inferred from virtual
 * (`/$bunfs`) paths or realpath heuristics:
 *
 * - standalone: `scripts/build.ts` compiles with `--define HPROF_STANDALONE=true`;
 *   the executable is the binary itself and takes no script argument.
 * - source: `bun src/main.ts`; the executable is the running Bun and the
 *   entry script is this module's sibling `main.ts`.
 */
import { fileURLToPath } from "node:url"

declare const HPROF_STANDALONE: boolean | undefined

export interface SelfInvocation {
  readonly kind: "source" | "standalone"
  /** Absolute program to exec. */
  readonly executable: string
  /** Arguments that precede hprof's own arguments. */
  readonly args: ReadonlyArray<string>
}

export const isStandalone: boolean = typeof HPROF_STANDALONE !== "undefined" && HPROF_STANDALONE === true

export const selfInvocation = (): SelfInvocation =>
  isStandalone
    ? { kind: "standalone", executable: process.execPath, args: [] }
    : { kind: "source", executable: process.execPath, args: [fileURLToPath(new URL("../main.ts", import.meta.url))] }
