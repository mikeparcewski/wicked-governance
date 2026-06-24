# Cross-App Reuse Map & Shared Seams

**Scope:** `wicked-governance` · `wicked-orchestration` · `wicked-council` · `wicked-agent`
**Status:** Design — not built. This document locks the *contracts between the four apps* and what each reuses from the existing wicked estate. Every per-app `ARCHITECTURE.md` references this file; if a per-app design contradicts this, this file wins until amended.

This is the spine. It exists so the four apps interlock instead of each re-inventing storage, events, and evidence. The rule from the collection holds: **reuse where it's smart, don't overcomplicate.**

---

## 1. The four apps

| App | One-liner | Family | Depends on (composition) |
|-----|-----------|--------|--------------------------|
| **wicked-governance** | Semantic governance layer — store policies/security/architecture/business rules; return the *relevant* ones for a plan/task/tool-call; record conformance with proof. | Node | collection (knowledge/memory/overlay) + **wicked-vault** (via EvidencePort) + bus |
| **wicked-orchestration** | Event-driven work orchestration — commands→events→projections over the bus; usable as skills *or* as agent hooks. | Node | **wicked-bus** + (command_iq event model as pattern) |
| **wicked-council** | Rust council — discover/probe real CLIs (user-extensible), dispatch work in isolation, let the agent **queue and poll** outcomes without burning tokens; rank CLIs by memory. | **Rust** | registry + **wicked-memory** (CLI rankings) + bus |
| **wicked-agent** | The harness/execution layer — wrap one or more agent CLIs, share state via the collection, plan → distribute (council) → execute under our rigor. | Node (CLI) | **all three above** + collection + (command_iq foundry as pattern) |

### Dependency DAG (build order = spine before fan-out)

```
                       wicked-bus ── wicked-vault ── collection (estate→memory→knowledge→overlay)
                            │              │                    │
        ┌───────────────────┼──────────────┼────────────────────┤
        ▼                   ▼              ▼                    ▼
 wicked-orchestration  wicked-council  wicked-governance   (semantic substrate)
        └───────────────────┴──────────────┴────────────────────┘
                                   ▼
                              wicked-agent          ← capstone; consumes the other three
```

Governance, orchestration, and council are independent building blocks (lane-disjoint — they can be designed/built in parallel). **wicked-agent is the capstone** and is designed last because it composes the other three.

---

## 2. Family placement & rationale

Two families already exist in the estate:

- **Rust semantic engines** (`estate` → `memory` → `knowledge` → `overlay`): Cargo workspaces, MCP stdio servers, shared `brain.db`, the five traits, crates.io. Heavy graph/recall.
- **Node agent-facing primitives** (`brain`, `vault`, `bus`, `testing`): npm, `skills/` + `agents/`, `lib/*.mjs`, `better-sqlite3`, fire-and-forget bus, graceful degradation. Thin, agent-facing, "skills + storage/APIs."

Placement:

- **governance / orchestration / agent → Node.** They are "a mix of skills and storage/APIs for the agent to use" — that is the Node family verbatim. They mirror `brain`/`vault`/`bus`/`testing` conventions.
- **council → Rust.** Explicit requirement, and it fits: it's a *compute/execution* engine (subprocess fan-out, probing, queue/poll, ranking math) that wants to run detached and cheap, exactly like the Rust engines. It exposes a thin Node skill surface for the agent (the same way the Rust engines are reached via skills/MCP).

---

## 3. Shared seams (the contracts)

These are the only places the four apps touch each other or the estate. Keep them narrow.

### 3.1 EvidencePort — governance ⇄ vault (the decided seam)

Governance **never embeds an evidence locker.** It defines a port and emits a claim; `wicked-vault` is the default adapter. (Decision: see `adr/0001-policy-evidence-seam.md`.)

```jsonc
// ConformanceClaim — what governance produces after evaluating a context against policies
{
  "claim_id": "ulid",
  "scope": "repo:wicked-agent",          // vault scope
  "phase": "tool-call:Bash",             // vault phase — the moment governed
  "policy_ids": ["sec.no-secrets-in-logs", "arch.no-cross-domain-writes"],
  "decision": "allow | deny | allow_with_conditions",
  "obligations": ["redact:token", "require:human-approval"],  // must-dos if allowed
  "evaluated_context_ref": "sha256:...", // hash of the plan/task/tool-call evaluated
  "criteria": "<the policy text/criteria that had to hold — frozen>",
  "evaluator_identity": "wicked-governance@<version>",
  "evaluated_at": "iso8601"
}
```

**The adapter contract** (what any evidence backend must implement; vault is the default):

```
record(claim)   -> evidence_id     // vault: record --scope --phase --claim --kind conformance
                                    //        --criteria <policy> --artifact <evaluation trace>
verify(id)      -> integrity       // vault: deterministic re-derive (CI-safe)
attest(id)      -> opinion         // vault: INDEPENDENT judge (evaluator ≠ governance)
crossCheck(scope, phase) -> PASS|REJECT|ERROR   // vault: contract gate
```

The elegance the user asked for: **the policy is the frozen `criteria`; the evaluation trace is the `payload`.** "Did this action conform, with proof?" becomes a `vault cross-check`. Governance and vault stay separate (single responsibility, independently useful); the port is what binds them. Swap the adapter (e.g., an enterprise GRC system) without touching governance.

### 3.2 Event vocabulary (`wicked.<noun>.<verb>` — bus convention)

All four are bus producers and (where noted) consumers. Fire-and-forget; degrade to no-op if the bus is absent. The interlock below is the value — governance gates orchestration phases; agent consumes council verdicts; etc.

| Event | Producer (domain) | Subdomain | Key consumers |
|-------|-------------------|-----------|---------------|
| `wicked.policy.registered` | wicked-governance | `governance.policy` | — |
| `wicked.policy.evaluated` | wicked-governance | `governance.evaluation` | wicked-agent, wicked-orchestration |
| `wicked.conformance.recorded` | wicked-governance | `governance.conformance` | wicked-orchestration (gate input), wicked-agent |
| `wicked.policy.violated` | wicked-governance | `governance.violation` | wicked-agent (halt), wicked-orchestration |
| `wicked.workflow.started` | wicked-orchestration | `orchestration.workflow` | wicked-agent |
| `wicked.phase.started` / `.ready-for-gate` / `.approved` / `.rejected` | wicked-orchestration | `orchestration.phase` | wicked-agent, wicked-governance (evaluate on gate) |
| `wicked.workflow.completed` | wicked-orchestration | `orchestration.workflow` | wicked-agent |
| `wicked.council.requested` | wicked-council | `council.request` | (worker) |
| `wicked.council.voted` | wicked-council | `council.verdict` | wicked-agent, wicked-orchestration |
| `wicked.cli.ranked` | wicked-council | `council.ranking` | — (feeds memory) |
| `wicked.agent.session.started` / `.plan.created` / `.work.distributed` / `.task.completed` / `.session.completed` | wicked-agent | `agent.session` | wicked-orchestration |

**Idempotency:** every event carries `idempotency_key` (UUID) and consumers are idempotent on it (command_iq rule). Orchestration additionally uses `causationId`/`correlationId` for the causal chain.

### 3.3 Semantic substrate access — collection (governance & agent)

Governance stores and retrieves policies **as knowledge + memory**, not as a new bespoke store:

- **Policy bodies + typed relations** (`refines`, `supersedes`, `applies-to`, `derived-from`) → `wicked-knowledge` (curated, citable, typed relations — exactly its purpose).
- **"Which policy fired, what happened, was it effective"** (experiential, decaying salience) → `wicked-memory` (5-tier, rrf_fuse recall, salience/decay).
- **"This code/plan node is governed by this policy"** cross-edges → `wicked-overlay` (`about` edges; recall a policy from a code seed with zero lexical overlap — the killer feature for "governance for THIS task").

Governance owns only the **selection/decision logic and the conformance ledger seam** — the substrate is reused. (See `adr/0002-semantic-policy-storage.md`.)

### 3.4 CLI-ranking memory — council

Council records, per (cli × work-kind), `{success, agreement_with_consensus, latency, cost-signal}` as **wicked-memory** entries so rankings rise/fall with salience/decay. The agent queries "best CLI for code-review" via memory recall. Council writes; agent/council read.

---

## 4. Reuse map (the matrix)

✅ reuse directly · 🔌 reuse via a seam/port · 🧬 reuse the *pattern* (not the code) · ➖ n/a

| | wicked-bus | wicked-vault | wicked-brain | wicked-memory | wicked-knowledge | wicked-overlay | wicked-testing | command_iq |
|---|---|---|---|---|---|---|---|---|
| **governance** | ✅ emit/consume | 🔌 EvidencePort (default adapter) | ✅ skill/CLI conventions | ✅ policy efficacy | ✅ policy bodies + relations | ✅ governed-by edges | 🔌 evidence reviewer agents | 🧬 EvidencePort lineage |
| **orchestration** | ✅ the backbone | 🔌 phase evidence (optional) | ✅ conventions | ➖ | ➖ | ➖ | 🔌 gate verdicts | 🧬 commands→events→projections, reducers, outbox, ports |
| **council** | ✅ emit voted/ranked | 🔌 transcript-as-evidence (optional) | ✅ memory store option | ✅ CLI rankings | ➖ | ➖ | ➖ | ➖ |
| **agent** | ✅ consume all | 🔌 work evidence | ✅ shared session state | ✅ via council | ✅ via governance | ✅ via governance | ✅ enforce rigor on wrapped CLIs | 🧬 foundry/build-floor harness shape |

**Anti-reuse (don't):** don't fork `vault`'s tamper-evidence into governance; don't build a second event bus inside orchestration; don't hardcode a CLI list in council; don't build a third storage layer when knowledge/memory/overlay already fit.

---

## 5. Shared conventions (every app must satisfy)

### Node tools (governance, orchestration, agent) — mirror `brain`/`testing`
- `package.json` with `bin`; `dependencies: better-sqlite3`, optional `wicked-bus`.
- `skills/<skill>/SKILL.md` (frontmatter `name` + `description` trigger; `## Process`; `## Hard rules`).
- `agents/*.md` with frontmatter (`name`, `description`, `model`, `allowed-tools`); 3-agent isolation where judgment is involved (executor ≠ reviewer; reviewer sees only evidence).
- `lib/*.mjs` plain ESM. SQLite local-first; **dual-write JSON-first then SQLite** (JSON wins; degrade to json-only). Schema migrations via `PRAGMA user_version`.
- Single CLI dispatcher (`wicked-<tool>-call <action> --param k=v`), JSON out, per-call audit breadcrumb, fire-and-forget bus emit.
- Fixed parameterized query library (no LLM-generated SQL) — the `oracle` pattern.

### Rust tool (council) — mirror the estate engines
- Cargo `[workspace]` + `[workspace.package]`; `crates/<name>-core` (types + traits) before fan-out; CLI + optional MCP/skill surface crate.
- Local-first SQLite default; bounded everything; **confidence + provenance on every ranking**, never present a heuristic as fact.
- CI gate: `build` (0 warnings) · `clippy -D warnings` · `test` · `fmt`. crates.io publish via tag.

### All apps
- **Gated delivery:** prove mechanically (attestation) → independent bounded verifier (evaluator ≠ creator) → cross-check. Reviewer + antagonist. The verdict is the verdict.
- **README convention:** hook → honest status (verifiably-true vs not-yet) → "where this fits" stack table → install → quickstart (skill/CLI/MCP) → architecture → build/test → roadmap → MIT.
- **Every "done" carries** evidence path + falsifier + still-not-done.
- **Cross-platform** (macOS/Linux + Windows): no bare `printf` without `%s`; Python for JSON in hooks with `python3 || python` fallback.

---

## 6. Open questions / risks (honest, unresolved)

1. **Governance evaluation latency.** Returning "relevant policies for THIS tool-call" on the hot path (every tool call) must be cheap. Likely needs a memory/overlay-backed cache + a fast lane. *Falsifier:* if p95 selection > ~50ms it's unusable as a pre-tool hook. (Open in governance ADR-0003.)
2. **Council token/context burden.** The whole point is the agent *doesn't* sit in-context waiting. Requires a detached worker + bus/poll. *Falsifier:* if the agent must stay resident to collect outputs, the design failed.
3. **wicked-agent vs command_iq overlap.** command_iq is a production event-sourced multi-agent platform. We chose: **pattern, not dependency** (CLI harness, learn the event model). Risk of slow re-derivation of solved problems — revisit deeper reuse after the exemplar proves out.
4. **Three "engagement levels" vs correctness.** Borrowing command_iq's rule: engagement (auto vs ask-human) governs the *reaction*, never whether the governance gate *fires*. Must hold across orchestration + agent.
5. **Who owns the workflow gate?** Orchestration owns phase state; governance owns conformance verdicts. The gate is `orchestration phase × governance conformance`. Seam defined in §3.2 but the precedence (does a REJECT conformance auto-reject the phase?) needs an ADR in orchestration.
