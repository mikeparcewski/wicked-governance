# Build Spine — Phased Plan · Test Strategy · Locked Contracts

**Status:** Phase 1 (skeletons). Companion to [`REUSE-MAP.md`](REUSE-MAP.md) (design spine). This is the *build* spine: it locks what every skeleton must satisfy so the four apps stay compatible as they're built in parallel. Run under `delivery-flow`; each phase/task runs `work-lifecycle`.

---

## 1. Test strategy (delivery-flow stage 3)

**Skeleton level — proves compatibility + validates the design (goal #2), cheaply, before features exist.** Each app must:
- install/build clean (Node: `npm i` + `--call health` returns ok; Rust: `cargo build` 0 warnings, `clippy -D`);
- declare its bus events — **producer events it emits + consumer events it subscribes to** — and they must be a subset of the locked catalog (§3.1); an **off-catalog event name fails the contract test** (negative pair);
- satisfy its seam obligation (§3.2): `wicked-governance` exposes the `EvidencePort` method set; consumers reference the `ConformanceClaim` shape; a missing method **fails** (negative pair);
- respond to a CLI `health`/`noop` action.

**Feature-batch level — E2E, tested together (reduces per-unit testing).** Each batch (§2) defines a cross-app flow with a `wicked-testing:acceptance` scenario (3-agent isolated: writer→executor→reviewer), positive + negative. The flow is asserted end-to-end, not each unit alone.

**Tooling:** contract-test validator for the seam (deterministic) · `/wicked-testing:acceptance` for behavior · `/wicked-garden:prove <claim> --with-attestations` + independent `wicked-vault attest` for sign-off (evaluator ≠ creator).

## 2. Phase & feature-batch plan (delivery-flow stage 4)

```
spine (T3) ─► Phase 1 skeletons ║ governance ║ orchestration ║ council ║ agent ─► gate (T8) ─► Phase 2+ batches
              (4 parallel lanes, lane-disjoint, per-package builds only)
```

Feature batches (each a phase; runs work-lifecycle; closed with attested E2E evidence):

| Batch | E2E flow | Apps exercised |
|-------|----------|----------------|
| **A — Governance loop** | register policy → `evaluate(context)` → decide → `conform` → vault evidence + independent attest | governance + vault + collection |
| **B — Orchestration gate** | workflow/phase events → governance auto-evaluates on `ready-for-gate` → conformance gates `approved` (deny⇒rejected) | orchestration + governance + bus |
| **C — Council** | `queue` → detached probe/dispatch → `voted` → memory-rank CLIs | council + memory + bus |
| **D — Agent harness** | session → plan → distribute (council) → execute (orchestration phases + governance hook) → vault evidence | agent + all three + collection |
| **E — Full E2E** | wicked-agent runs one real small task across a repo, governed + gated + evidenced, soup-to-nuts | all |

**Parallelization:** lane-disjoint apps build in parallel (per-package builds only — ENOSPC scar, `parallel-fanout`). Batches **serialize on shared seams**: A before B (B needs the governance loop); C parallel to A/B (disjoint); D after A/B/C (consumes all); E last. **DoD:** all features complete; every batch E2E green + attested; no open NO-GO; honest status names anything still not true.

## 3. Locked shared contracts (T3 — the spine; skeletons validate against this)

### 3.1 Event catalog (machine-readable — source of truth = REUSE-MAP §3.2)

```json
{
  "version": "1.0.0",
  "convention": "wicked.<noun>.<verb>",
  "events": [
    {"type": "wicked.policy.registered",     "producer": "wicked-governance",     "subdomain": "governance.policy",        "consumers": []},
    {"type": "wicked.policy.evaluated",       "producer": "wicked-governance",     "subdomain": "governance.evaluation",    "consumers": ["wicked-agent","wicked-orchestration"]},
    {"type": "wicked.conformance.recorded",   "producer": "wicked-governance",     "subdomain": "governance.conformance",   "consumers": ["wicked-orchestration","wicked-agent"]},
    {"type": "wicked.policy.violated",        "producer": "wicked-governance",     "subdomain": "governance.violation",     "consumers": ["wicked-agent","wicked-orchestration"]},
    {"type": "wicked.workflow.started",       "producer": "wicked-orchestration",  "subdomain": "orchestration.workflow",   "consumers": ["wicked-agent"]},
    {"type": "wicked.workflow.completed",     "producer": "wicked-orchestration",  "subdomain": "orchestration.workflow",   "consumers": ["wicked-agent"]},
    {"type": "wicked.phase.started",          "producer": "wicked-orchestration",  "subdomain": "orchestration.phase",      "consumers": ["wicked-agent"]},
    {"type": "wicked.phase.ready-for-gate",   "producer": "wicked-orchestration",  "subdomain": "orchestration.phase",      "consumers": ["wicked-agent","wicked-governance"]},
    {"type": "wicked.phase.approved",         "producer": "wicked-orchestration",  "subdomain": "orchestration.phase",      "consumers": ["wicked-agent"]},
    {"type": "wicked.phase.rejected",         "producer": "wicked-orchestration",  "subdomain": "orchestration.phase",      "consumers": ["wicked-agent"]},
    {"type": "wicked.council.requested",      "producer": "wicked-council",        "subdomain": "council.request",          "consumers": []},
    {"type": "wicked.council.voted",          "producer": "wicked-council",        "subdomain": "council.verdict",          "consumers": ["wicked-agent","wicked-orchestration"]},
    {"type": "wicked.cli.ranked",             "producer": "wicked-council",        "subdomain": "council.ranking",          "consumers": []},
    {"type": "wicked.agent.session.started",  "producer": "wicked-agent",          "subdomain": "agent.session",            "consumers": ["wicked-orchestration"]},
    {"type": "wicked.agent.plan.created",     "producer": "wicked-agent",          "subdomain": "agent.session",            "consumers": []},
    {"type": "wicked.agent.work.distributed", "producer": "wicked-agent",          "subdomain": "agent.session",            "consumers": []},
    {"type": "wicked.agent.task.completed",   "producer": "wicked-agent",          "subdomain": "agent.session",            "consumers": ["wicked-orchestration"]},
    {"type": "wicked.agent.session.completed","producer": "wicked-agent",          "subdomain": "agent.session",            "consumers": ["wicked-orchestration"]}
  ]
}
```
Every event carries `idempotency_key` (UUID); consumers idempotent on it. Orchestration adds `correlationId`/`causationId`.

### 3.2 EvidencePort interface (governance ⇄ vault; ADR-0001)

```
ConformanceClaim = { claim_id, scope, phase, policy_ids[], decision: "allow"|"deny"|"allow_with_conditions",
                     obligations[], evaluated_context_ref, criteria, evaluator_identity, evaluated_at }

EvidencePort:
  record(claim: ConformanceClaim) -> { evidence_id, recorded_via }
  verify(evidence_id)             -> { hash_ok, status }           # deterministic, CI-safe
  attest(evidence_id, opinion)    -> { attestation_id }            # INDEPENDENT; evaluator ≠ creator
  crossCheck(scope, phase)        -> "PASS" | "REJECT" | "ERROR"
```
Default adapter = `wicked-vault` (`record`→vault record with policy as frozen `criteria`, eval trace as payload; `attest`→vault attest; `crossCheck`→vault cross-check). Swappable.

### 3.3 Gate precedence (orchestration owns the transition; ADR-0003)

| governance `decision` | phase resolves to |
|---|---|
| `deny`/`reject` | `rejected` (the `approved` edge is blocked) |
| `allow_with_conditions` | `approved_with_conditions` (obligations carried onto the phase) |
| `allow` | `approved` |
| no verdict / governance absent | stays `gate_running` (never silent-approve) |

Engagement level (auto vs ask-human) governs the *reaction*, never whether the gate fires.

### 3.4 Conformance test (what makes T3 testable, not just prose)

Each skeleton ships `test/contract.*` that: (a) loads §3.1 and asserts the app's declared producer/consumer events are all in the catalog with matching subdomains; (b) governance asserts the `EvidencePort` method set exists; (c) negative cases (off-catalog event, missing method) fail. A shared validator asserts this contract file stays complete vs `REUSE-MAP.md` (drift detection).

## 4. Phase 1 fan-out plan (next execution)

1. **Spine (no fan-out):** this doc + a machine-readable `contracts/events.json` + the validator. Locked by me under the full work-lifecycle (high blast-radius).
2. **4 parallel `crew:implementer` in isolated worktrees**, one per app, each scaffolds its skeleton to pass §3.4 + green build. Per-package builds only; lane-disjoint; base-guard on dispatch SHA (`parallel-fanout`).
3. **Independent verification** (different agent type) re-derives each skeleton's green from clean; kills over-claims.
4. **Gate (T8):** `/wicked-garden:prove skeleton-compat --with-attestations` across all four + independent attest. Design compatibility validated ⇒ Phase 2 batches unblock.
