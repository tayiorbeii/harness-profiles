// Facade ownership integrity through the public facade seam: every substantive
// byte of a generated facade, including the executable shebang, is covered, so
// a user edit anywhere is refused rather than silently overwritten by prepare.
import { describe, expect, test } from "bun:test"
import { classifyFacade, facadeContent } from "../../src/integrations/t3/facade.ts"

const target = { node: "/original/node", self: { kind: "source" as const, executable: "/bin/echo", args: [] }, profile: "ui-expert", variant: "pi" as const }
const generated = facadeContent(target)
const classify = (content: string) => classifyFacade(content, 0o755, "ui-expert", "pi").kind

describe("T3 facade ownership integrity", () => {
  test("an unmodified generated facade is owned, including one bound to an older interpreter", () => {
    expect(classify(generated)).toBe("owned")
    // A legitimate facade from an earlier binding stays owned so preparation can update it as stale.
    expect(classify(facadeContent({ ...target, node: "/older/node" }))).toBe("owned")
  })

  test("an edited shebang is refused as a user edit, not owned", () => {
    const edited = generated.replace("#!/original/node", "#!/edited/node")
    expect(edited).not.toBe(generated)
    expect(classify(edited)).toBe("edited")
  })

  test("edits to the ownership header itself are not owned", () => {
    const [shebang, header, ...rest] = generated.split("\n")
    const parsed = JSON.parse(header!.slice(header!.indexOf("{")))
    const withHeader = (value: object) => [shebang, `${header!.slice(0, header!.indexOf("{"))}${JSON.stringify(value)}`, ...rest].join("\n")
    expect(classify(withHeader({ ...parsed, note: "user" }))).not.toBe("owned")
    expect(classify(withHeader({ ...parsed, version: parsed.version + 1 }))).not.toBe("owned")
    expect(classify([shebang, `${header} `, ...rest].join("\n"))).not.toBe("owned")
  })
})
