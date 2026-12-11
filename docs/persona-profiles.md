# Persona skill profiles

Start with `hprof ux-researcher pi` for customer discovery, or `hprof ui-designer pi` for interface design. Replace `pi` with an installed, ready `claude`, `codex`, or `omp`. These short commands require the profiles to have been configured in the registered manifest; the recipe alone does not register them.

## Source and scope

Reviewed repository: [tayiorbeii/pi-persona-teams](https://github.com/tayiorbeii/pi-persona-teams), revision [`296f451`](https://github.com/tayiorbeii/pi-persona-teams/tree/296f451b32c52224fb5488e08639407e855f7a9e/skills).

The catalog has **87 skills: 42 book/framework skills, 44 `gstack-*` operational skills, and one `persona-team` orchestration skill**. The [selection recipe](../profiles/persona-teams.json) groups all 42 expertise skills into **13 task-focused profiles**, each with 3–6 expertise skills. Shared foundations deliberately appear in more than one profile. Names and selections come from skill descriptions, framework sections, cross-references, and author/source sections—not just the existing `metadata.collection` tags.

These are methodological lenses, not impersonations or endorsements by the authors. The book authors below are distinct from the skill publisher: the framework bundles credit Wondel.ai / `wondelai/skills` and retain their upstream attribution. No skill bodies, source metadata, installer ledgers, or canonical persona agent files were rewritten.

The repository's ten `agents/*.md` roles serve a different purpose: constrained delegation with tool/authority contracts and copied methods. Selecting skills does **not** install those agents, reproduce their contracts, enable attestation, grant tools, or authorize delegation. There is no dedicated security or QA book bundle here, so no misleading security/QA specialist profile was invented.

## Research and product

### `ux-researcher`

**Use for:** interview scripts, customer-problem discovery, research synthesis, and prototype-test plans. **Output:** unbiased questions, evidence-backed opportunities, explicit assumptions, and a small validation experiment.

Exact expertise skills: `mom-test`, `jobs-to-be-done`, `continuous-discovery`, `lean-ux`, `design-sprint`, `ux-heuristics`.

Sources: Rob Fitzpatrick (*The Mom Test*); Clayton Christensen and collaborators (Jobs to Be Done / *Competing Against Luck*); Teresa Torres (*Continuous Discovery Habits*); Jeff Gothelf and Josh Seiden (*Lean UX*); Jake Knapp and collaborators (*Sprint*); Steve Krug and Jakob Nielsen (usability).

**Why The Mom Test goes here:** its rules concern past customer behavior, non-leading questions, and evidence rather than compliments. That makes it a UX/customer-research method, not a visual-design method, even though its source collection tag says `product-strategy`. Heuristics support inspection and test planning but are not a substitute for real participant research. Do not invent interviews, quotes, participants, or validation results.

### `product-strategist`

**Use for:** deciding what to build, defining outcomes, choosing MVP experiments, and cutting scope. **Output:** a bounded product bet with risks, learning metrics, and an explicit stop/pivot condition.

Exact expertise skills: `inspired-product`, `lean-startup`, `jobs-to-be-done`, `continuous-discovery`, `37signals-way`.

Sources: Marty Cagan (*Inspired* / empowered product teams); Eric Ries (*The Lean Startup*); Christensen; Torres; Jason Fried, David Heinemeier Hansson, and Ryan Singer (*Getting Real*, *Rework*, *Shape Up*).

The researcher establishes evidence; this profile turns it into product choices. Use discovery methods for uncertain demand and shaping for bounded delivery, not as competing mandatory processes.

## Experience design

### `ui-designer`

**Use for:** everyday application screens, information hierarchy, forms, and interaction states. **Output:** a usable interface or concrete design changes, with accessibility and feedback considered.

Exact expertise skills: `refactoring-ui`, `design-everyday-things`, `ux-heuristics`, `microinteractions`, `web-typography`.

Sources: Adam Wathan and Steve Schoger (*Refactoring UI*); Don Norman (*The Design of Everyday Things*); Krug/Nielsen; Dan Saffer (*Microinteractions*); Jason Santa Maria (*On Web Typography*).

This is a separate profile, not a replacement for the existing broader `ui-expert`. Research and product habit strategy stay out of its default skill set.

### `creative-director`

**Use for:** distinctive brand sites, editorial experiences, creative portfolios, and deliberate art direction. **Output:** an intentional visual concept with typography, composition, motion, and performance constraints.

Exact expertise skills: `top-design`, `web-typography`, `refactoring-ui`, `high-perf-browser`.

Sources: the agency-practice synthesis in `top-design` (not a single author/book); Santa Maria; Wathan/Schoger; Ilya Grigorik (*High Performance Browser Networking*).

Kept separate because an expressive marketing site and a quiet productivity interface optimize different things. Browser networking knowledge is not permission to use a different browser automation stack.

### `ios-designer`

**Use for:** native iPhone/iPad navigation, layout, accessibility, and interaction design. **Output:** platform-appropriate UI guidance or implementation using native conventions.

Exact expertise skills: `ios-hig-design`, `design-everyday-things`, `microinteractions`, `ux-heuristics`.

Sources: Apple's Human Interface Guidelines (platform documentation, not an individual persona); Norman; Saffer; Krug/Nielsen.

Native HIG conventions take priority over web-specific layout or typography prescriptions.

### `retention-designer`

**Use for:** onboarding drop-off, activation friction, healthy return behavior, and progress feedback. **Output:** a friction diagnosis and a measurable, consent-respecting retention experiment.

Exact expertise skills: `improve-retention`, `hooked-ux`, `drive-motivation`, `microinteractions`.

Sources: BJ Fogg (*Tiny Habits* / B=MAP); Nir Eyal (*Hooked*); Daniel Pink (*Drive*); Saffer.

This is behavioral product design, not acquisition marketing. Prefer user value, ability, autonomy, and useful feedback over manipulative notifications or variable rewards for their own sake.

## Market and revenue

### `positioning-strategist`

**Use for:** competitive alternatives, differentiation, best-fit customers, and mainstream adoption. **Output:** positioning context plus a focused segment/beachhead recommendation.

Exact expertise skills: `obviously-awesome`, `blue-ocean-strategy`, `crossing-the-chasm`, `jobs-to-be-done`.

Sources: April Dunford (*Obviously Awesome*); W. Chan Kim and Renée Mauborgne (*Blue Ocean Strategy*); Geoffrey Moore (*Crossing the Chasm*); Christensen.

Positioning chooses the context; it is not the same job as writing copy. Market creation and beachhead tactics apply at different stages—do not force both onto every business.

### `brand-storyteller`

**Use for:** homepage messaging, product explanations, pitch narratives, and memorable copy. **Output:** customer-centered messaging grounded in a stated positioning decision.

Exact expertise skills: `storybrand-messaging`, `made-to-stick`, `obviously-awesome`.

Sources: Donald Miller (*Building a StoryBrand*); Chip and Dan Heath (*Made to Stick*); Dunford.

Small by design: positioning supplies context, StoryBrand supplies narrative structure, and SUCCESs checks memorability. This is not an outbound or campaign-execution profile.

### `growth-marketer`

**Use for:** acquisition planning, funnel diagnostics, assessments, referrals, and conversion experiments. **Output:** an acquisition/funnel plan with evidence, hypotheses, and measurement—not fabricated conversion lifts.

Exact expertise skills: `one-page-marketing`, `cro-methodology`, `scorecard-marketing`, `influence-psychology`, `contagious`.

Sources: Allan Dib (*The 1-Page Marketing Plan*); Karl Blanks and Ben Jesson (Conversion Rate Experts / *Making Websites Win*); Daniel Priestley (*Scorecard Marketing*); Robert Cialdini (*Influence*); Jonah Berger (*Contagious*).

Treat benchmarks and numeric claims in the source methods as hypotheses requiring current evidence, never guaranteed results. No ad spend, publication, or campaign launch is authorized by selecting this profile.

### `sales-strategist`

**Use for:** offer packaging, B2B pipeline design, qualification, and negotiation preparation. **Output:** a proposed offer/process or negotiation brief; no automatic outreach.

Exact expertise skills: `hundred-million-offers`, `predictable-revenue`, `negotiation`, `influence-psychology`.

Sources: Alex Hormozi (*$100M Offers*); Aaron Ross and Marylou Tyler (*Predictable Revenue*); Chris Voss and Tahl Raz (*Never Split the Difference*); Cialdini.

Keep offer value, outbound process, and interpersonal negotiation distinguishable. No invented scarcity, deceptive claims, or contact with prospects without authority.

## Engineering and operations

### `software-craftsperson`

**Use for:** readable implementation, code review, and safe refactoring. **Output:** the smallest behaviorally verified change or concrete review findings.

Exact expertise skills: `clean-code`, `refactoring-patterns`, `software-design-philosophy`, `pragmatic-programmer`.

Sources: Robert C. Martin (*Clean Code*); Martin Fowler (*Refactoring*); John Ousterhout (*A Philosophy of Software Design*); Andrew Hunt and David Thomas (*The Pragmatic Programmer*).

These lenses sometimes disagree: many tiny functions are not automatically better than a deep module. Existing behavior, project conventions, measured complexity, and the task's scope decide—not a mechanical score-maximizing checklist.

### `systems-architect`

**Use for:** domain/service boundaries, data models, consistency, scalability, and resilience. **Output:** explicit constraints, alternatives, tradeoffs, failure behavior, and a bounded design.

Exact expertise skills: `clean-architecture`, `domain-driven-design`, `software-design-philosophy`, `system-design`, `ddia-systems`, `release-it`.

Sources: Martin (*Clean Architecture*); Eric Evans (*Domain-Driven Design*); Ousterhout; Alex Xu (*System Design Interview*); Martin Kleppmann (*Designing Data-Intensive Applications*); Michael Nygard (*Release It!*).

Do not turn every small application into distributed services or a full architectural ceremony. `release-it` adds production-failure reasoning, not deployment authority.

### `team-operator`

**Use for:** team operating rhythms, accountability, scope discipline, and motivation. **Output:** a minimal operating/process proposal with a measurable improvement target.

Exact expertise skills: `traction-eos`, `37signals-way`, `drive-motivation`.

Sources: Gino Wickman (*Traction* / EOS); Fried/Hansson/Singer; Pink.

There is an intentional tension: EOS supplies structure; 37signals challenges unnecessary structure; Drive protects autonomy. Choose the lightest useful practice for the team's size rather than imposing both systems wholesale.

## What was deliberately left out

All **44 `gstack-*` skills** remain outside these profiles. They are operational workflows, not just book expertise. For example, `gstack-ship` includes push/PR actions, `gstack-land-and-deploy` includes PR merging and deployment, `gstack-browse` prescribes another browser, and `gstack-setup-browser-cookies` imports browser cookies. Such capabilities need a separate task and compatibility review; persona selection must not silently authorize them. Even read-only `gstack` review skills were not mixed into this first expertise-only collection.

`persona-team` is also excluded. It is a Pi-specific orchestration facade, not an expertise method or a prerequisite for using these skills. Nothing here starts child agents or requires paid model calls.

Several skills link to sibling methods outside their profile. Cross-references are reading suggestions, not automatic additions to the selected skill catalog. Revisit a selection explicitly if a task truly needs another method. Individual skill scores are advice, not new acceptance criteria or mandatory review loops.

## Configuration contract

The JSON recipe is **not** directly accepted by `hprof configure`. Compose it into a separate complete proposal based on the current manifest, then preview and apply with the normal stale-preview token. Preserve all unrelated sources, profiles, identity settings, models, targets, and MCP selections.

For a configuration built from this recipe:

- Declare a source (for example `persona-teams`) rooted at the clone's canonical `skills` directory, with `origin: "manual"` and owner `tayiorbeii/pi-persona-teams`. Do not copy or rewrite the installed clone.
- Use explicit `persona-<skill-name>` bindings to that source and relative bundle path if any native skill names (such as `refactoring-ui`, `ux-heuristics`, or `microinteractions`) already exist in another source. A profile must never select both copies of the same native skill name.
- Use `cwd: "."` and omit `agents` unless you want to restrict harnesses, so Pi, Claude Code, Codex, and OMP targets remain available subject to readiness.
- Exclude `hprof` (and any code-only base skills) from specialist profiles where they do not apply, while preserving your existing `base` skills and pre-existing profiles.
- Compare new profile names against any existing profiles before applying rather than overwriting them. The recipe is a selection snapshot, not a version pin on the external checkout; updating or moving that clone requires revalidation. Neither Git history here nor a passing plan restores external skill contents.

### Verifying your configuration

After applying to your manifest, verify without starting a model session:

- Confirm all selected skills resolve to exact canonical paths with current `SKILL.md` fingerprints and no duplicate native names.
- Run `hprof resolve <manifest> <profile> --json` and `hprof plan <manifest> <profile> <agent> <mode> --json` for each profile and harness you use.
- Re-running `hprof configure` on the same proposal should report every profile unchanged.

These are configuration checks, not end-to-end model runs. Recheck readiness and source hashes after upgrades.

`hprof resolve <manifest> <profile> --json` reports the exact selected paths and fingerprints. `hprof plan <manifest> <profile> <agent> <mode> --json` checks static launch readiness without opening a session. A passing plan is not proof of login, successful model execution, usable downstream tools, or live browser verification. Profiles curate context; host instructions and permissions still apply.
