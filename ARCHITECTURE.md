# wicked-governance — Architecture

**Status:** design. Shared contracts in [`docs/REUSE-MAP.md`](docs/REUSE-MAP.md); decisions in [`docs/adr/`](docs/adr/).

wicked-governance is a Node agent-tool (mirrors `wicked-brain` / `wicked-testing`). It owns **selection + decision + the conformance-ledger seam**. It reuses the collection for storage and `wicked-vault` for evidence. The discipline: *store rules as knowledge, select by semantics, decide deterministically, prove with delegated evidence.*

## 1. What it owns vs. reuses

| Concern | Owner | Where |
|--------|-------|-------|
| Policy bodies, typed relations (`refines`/`supersedes`/`applies-to`) | **reuse** | `wicked-knowledge` |
| Policy efficacy / "did this rule help" (salience, decay) | **reuse** | `wicked-memory` |
| "code/plan node X is governed by policy Y" cross-edges | **reuse** | `wicked-overlay` (`about` edges) |
| **Decision index** (fast lookup: phase/applies-to → candidate policies) | **own** | local SQLite |
| **Decision engine** (allow/deny/obligations from selected policies) | **own** | `lib/decide.mjs` |
| **Conformance ledger seam** (claim → evidence adapter) | **own (seam)** | `lib/evidence-port.mjs` |
| Tamper-evident evidence, attestation, contracts | **reuse** | `wicked-vault` (default adapter) |

Governance stores **no policy text of its own** — it writes policies into knowledge and keeps only a derived **decision index** (a cache/projection) for hot-path selection. The index is rebuildable from knowledge; if it's lost, governance still works (slower). This is the "don't build a third storage layer" rule from the reuse map.

## 2. The evaluation loop

```
        register                       evaluate (hot path)                conform
  rule ──────────► knowledge      context ──► SELECT ──► DECIDE ──► claim ──► EvidencePort ──► vault
                   + overlay        (plan/      │          │                    │
                   + index          task/    candidates  allow/deny/        record→verify→attest
                                    toolcall)  (cheap)   obligations           →cross-check
```

1. **SELECT** — given `{scope, phase, context}`, find candidate policies. Three signals, fused:
   - `applies-to` exact match on phase/tool (index lookup — microseconds).
   - `wicked-overlay` `about` edges from the context's code/plan nodes (recall a policy from a code seed with zero lexical overlap — the differentiator).
   - `wicked-memory` recall for similar past contexts (rrf_fuse).
   Bounded result set, ranked, with confidence + provenance per candidate.
2. **DECIDE** — deterministic engine over selected policies: precedence by `severity` then `refines`/`supersedes` graph; `deny` dominates; otherwise `allow` with merged `obligations`. No model call on the hot path — the decision is reproducible (ADR-0003).
3. **OBLIGATE** — return `obligations[]` the caller must satisfy (`redact:token`, `require:human-approval`). A pre-tool **hook** can enforce; a **skill** caller is told.
4. **CONFORM** — emit a `ConformanceClaim` (shape in reuse map §3.1). The policy text is the **frozen `criteria`**; the evaluation trace is the **payload**. Hand to the EvidencePort → vault records it; later, an independent agent attests it (evaluator ≠ governance).

## 3. Storage (owned: the decision index + ledger pointers)

Local SQLite, dual-write JSON-first (degrade to json-only), `PRAGMA user_version` migrations — the collection convention.

```sql
-- policies: a thin projection of knowledge (source of truth = wicked-knowledge)
policy_index(policy_id TEXT PK, kind TEXT, severity TEXT, applies_to TEXT,
             knowledge_ref TEXT, criteria TEXT, confidence REAL, provenance TEXT,
             updated_at TEXT, deleted INT DEFAULT 0)
CREATE INDEX idx_applies ON policy_index(applies_to);
CREATE INDEX idx_kind ON policy_index(kind);

-- conformance: pointers into the evidence adapter, never the evidence itself
conformance(claim_id TEXT PK, scope TEXT, phase TEXT, decision TEXT,
            policy_ids TEXT, obligations TEXT, evidence_id TEXT,
            evidence_adapter TEXT, evaluated_at TEXT, evaluator_identity TEXT)
CREATE INDEX idx_conf_scope_phase ON conformance(scope, phase);

-- meta
meta(k TEXT PK, v TEXT)   -- schema_version, index_built_from (knowledge digest)
```

`policy_index.criteria` and `knowledge_ref` mean a verifier can always recover the authoritative policy from knowledge; the index is a cache, not a fork.

## 4. Surface — skills, agents, hooks

**Skills** (`skills/<skill>/SKILL.md`), each dispatches to the CLI/engine:
- `governance:register` — write a policy to knowledge + index + overlay edges.
- `governance:evaluate` — the hot path; select + decide + return claim. **Token-cheap by design** (no model call).
- `governance:conform` — record conformance via the EvidencePort.
- `governance:review` — dispatch the independent attestation (separate agent).
- `governance:explain` — "why did this decision happen?" — trace selected policies + precedence.

**Agents** (`agents/*.md`, 3-agent isolation where judgment is involved):
- `policy-author` — turns prose/standards into typed policies with `applies-to` + `criteria` (writer).
- `conformance-attester` — **independent** judge; sees only the claim + evidence (criteria + trace), never governance's own reasoning, and renders `pass`/`reject`/`unclear` via the vault attest path. Evaluator ≠ creator.

**Hook mode** (the "implemented as hooks within the agent" path): a `PreToolUse` hook calls `evaluate`; on `deny` it blocks, on `allow_with_conditions` it injects obligations. Same engine as the skill — one decision path, two entry points. **Engagement level governs the reaction, never whether the gate fires** (reuse map §6.4).

## 5. Seams (only these touch the outside)

- **EvidencePort** (`lib/evidence-port.mjs`) — `record/verify/attest/crossCheck`; default adapter = `wicked-vault`; swappable (ADR-0001).
- **Collection client** — knowledge (register/relate), overlay (`about` edges), memory (efficacy recall). Read via their CLI/MCP; degrade gracefully if a substrate engine is absent (selection falls back to index-only).
- **Bus** — emit `wicked.policy.registered|evaluated|violated`, `wicked.conformance.recorded`; consume `wicked.phase.ready-for-gate` to auto-evaluate at orchestration gates. Fire-and-forget.

## 6. Open questions (honest)

1. **Hot-path latency** (reuse map §6.1) — the dominant risk. Mitigation: index-only fast lane + async overlay/memory enrichment; benchmark gates the design. ADR-0003.
2. **Policy conflict resolution** — precedence graph is sketched (severity + refines/supersedes); needs a worked spec + antagonist tests for cycles and equal-severity ties.
3. **Gate precedence with orchestration** — does a `reject` conformance auto-reject a phase, or advise? Cross-team seam; resolved in orchestration's ADR (reuse map §6.5).
4. **Substrate coupling** — selection quality depends on overlay/memory being populated. Cold-start (no edges yet) degrades to `applies-to` matching only; acceptable but must be stated to callers (honest status).
