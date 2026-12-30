# Deep Cuts: Documentation Strategy

What we write down, where, and what we leave out. It owns **ownership**: for any fact, one place that states it. [testing.md](./testing.md) does the same for claims and tests.

## 1. Goal

A reader, human or agent, should find a fact in one place and be able to trust it, and a change should touch only the documents that own the fact it changes. Every sentence costs reading time, context and upkeep, so it has to tell the reader something the code, the tests and the other documents do not.

## 2. Tenets

| # | Tenet | In practice |
|---|---|---|
| **DT1** | **One fact, one owner.** | A fact is stated in one document (section 4). Others link to it. A summary is allowed where it says which document owns the detail. |
| **DT2** | **Describe the system as it is now.** | Rewrite the sentence that changed and delete what it superseded. No "As built", "Deviations" or "previously" blocks, and no amendment tables. |
| **DT3** | **History lives in git and GitHub.** | What a step did, commit counts, intermediate measurements and review rulings go in the PR body. A document cites an issue only where it records a decision or points at open work. |
| **DT4** | **Write what the code cannot say.** | Contracts, invariants, reasons and rejected alternatives. Not a narration of the implementation: name the module and let it speak. |
| **DT5** | **Give the reason with the decision.** | A rule without a "because" gets re-argued or silently broken. |
| **DT6** | **Never claim more than is proven.** | Designed, built and proven are different. An unproven or unbuilt item says so where it is described and names the step or issue that will settle it. |
| **DT7** | **Prefer a check to a promise.** | A statement that a test or script can hold true gets one ([testing.md](./testing.md) B1), for example a command list, a file layout or a matrix. |
| **DT8** | **Docs ship with the change.** | The PR that changes behaviour changes the owning document. A later "docs PR" is not a plan. |
| **DT9** | **Write to be scanned.** | A short section that opens with its point. A table for parallel facts, prose for reasoning. One idea per cell: a cell that needs paragraphs becomes a section. |
| **DT10** | **Identifiers are stable.** | Code, tests and issues cite section and invariant IDs (P5, V2, TT1). Do not renumber or reuse one; when a section must move, fix every citation in the same PR. |
| **DT11** | **Everything is public.** | No personal emails, account or project numbers, tokens or secret values. Use placeholders. |
| **DT12** | **Deleting is normal work.** | Remove stale, duplicated and superseded text when you find it. If a fact only moved, the PR says where. |

## 3. Choosing where a fact goes

Take the first "yes".

1. Is it a rule of the game, as a player would understand it? `gameplay.md`.
2. Is it what a component promises to the others, whatever the technology? HLD.
3. Is it why we use a service or tool, or how a component maps onto Firebase? `tech-stack.md`.
4. Is it how one component works: schemas, wire formats, algorithms, screens, invariants? The LLD that owns the component.
5. Is it which test proves a claim? `testing.md`.
6. Is it a command you run, a prerequisite or a gate? Root `README.md`. A command that only makes sense inside one package goes in that package's README.
7. Is it how an agent should work in this repo? `AGENTS.md`, or a skill if it is a procedure for one kind of task.
8. Is it only true of one line or function? A code comment.
9. Is it what happened, or what is left to do? A PR, commit or issue.

If none fits, it probably does not need writing down.

## 4. Documentation contracts

Each contract lists what a document **owns** and what it **leaves to others**.

| Document | Owns | Leaves |
|---|---|---|
| [gameplay.md](./gameplay.md) | Game rules and rule decisions. The source of truth: where another document disagrees, it is wrong. | How anything is implemented |
| [high-level-design.md](./high-level-design.md) | Components, responsibilities, invariants and contracts between them; the index of LLDs | Schemas, wire formats, UI, technology choices |
| [tech-stack.md](./tech-stack.md) | Technology choices and how components map onto Firebase | Detail an LLD owns |
| [lld/](./lld/) | One component or concern each, in full: design, invariants, open questions | Other components' detail (link to it); test ownership |
| [testing.md](./testing.md) | Test tenets and which tests own which claim | Runner setup (LLD 0), test design within a component (its LLD) |
| Root `README.md` | Getting started, commands, gate levels, package layout | Design and its reasons |
| Package READMEs | Running and working in that package, module map | Design (link to the LLD) |
| [playtest-agents.md](./playtest-agents.md) | The playtest runbook | CLI options (`scripts/README.md`) |
| [mockups/](./mockups/) | Design aids for screens. Where a mockup and an LLD disagree, the LLD wins. | Current behaviour |
| `AGENTS.md` | Conventions for agents and pointers to the documents above | Anything those documents say |
| `.agents/skills/` | Step-by-step procedures for one kind of task | Project facts (link to them) |

## 5. Shape of an LLD

- A status line that says what is built and what is only designed, naming the milestone.
- Scope, and links to the documents it depends on.
- Decisions with their reasons.
- The design, then numbered invariants and how they are tested.
- Open questions. A settled one is written into the section it decides, and its entry shrinks to one line: "Resolved (#issue)" and where the answer now lives. The number stays (DT10).

## 6. Where the docs do not yet meet this

- **Status (DT6).** LLDs 0–7 all say "draft v0.1", so a reader cannot tell built design from unbuilt (for example, most of LLD 6).
- **History in the spec (DT2, DT3).** `apps/web/README.md` lists what was built by step number; LLD 6 section 9 is a table of amendments to other documents; LLD 7 keeps at least one "Deviation" note; HLD 3.11 tracks which steps have shipped.
- **Duplication (DT1).** The root README's layout section repeats the state and cost of the privacy proof, which LLD 2 section 11 owns.
- **Open questions (section 5).** LLDs 1, 2, 4 and 5 keep the full argument in resolved entries, not one line and a pointer.
- **Scanability (DT9).** LLD 7 is over a quarter of all design text, and many table cells and lines across the LLDs run to several hundred characters.
- **Checks (DT7).** Nothing fails on a broken relative link or a stale section reference.
