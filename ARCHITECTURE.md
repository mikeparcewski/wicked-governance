# wicked-governance — Architecture

A Rust crate that stores policies and records deterministic conformance decisions on the **shared `wicked-estate` graph store** — no model on the decision path, so the same context always yields the same `ConformanceClaim`.

## What it owns vs reuses

| Concern | Owns / Reuses | Where |
|---------|---------------|-------|
| The `Policy` model + its estate-`Node` projection | **owns** | `domain.rs` (`Policy`/`Effect`/`Severity`/`Trigger`, `ToNode`/`FromNode`) |
| The deterministic decision engine (select → decide → conform) | **owns** | `engine.rs` |
| `ConformanceClaim` / `Decision` wire types, the `synthetic_symbol` keying, the bus `emit` seam, the node-kind constants (`POLICY`, `CONFORMANCE_CLAIM`) | **reuses** | `wicked-apps-core` |
| `Node` / `Edge` / `NodeKind` / `EdgeKind::Governs`, the `SqliteStore` + `GraphStore`/`GraphRead` traits, `SymbolQuery` | **reuses** | `wicked-estate-core` / `wicked-estate-store` |

Governance keeps **no storage of its own** — both policies and conformance claims are ordinary nodes on the shared estate graph. There is no second database, no JSON ledger, no bespoke index.

## Data model on the estate store

Everything persists through the `wicked-apps-core` `ToNode`/`FromNode` seam; the whole struct is serialized into `Node.metadata` (one bag, lossless round-trip), keyed by a stable `Symbol::synthetic`.

- **`Policy`** → `Node(kind = NodeKind::Other(wicked_apps_core::POLICY))` — `POLICY == "policy"`. Keyed by `synthetic_symbol(POLICY, &policy.id)`; every field (`id`, `kind`, `applies_to`, `effect`, `trigger`, `obligations`, `criteria`, `severity`, `rule`) lives in metadata. The node `name` is the policy id (human-addressable, not load-bearing).
- **recorded conformance** → `Node(kind = NodeKind::Other(wicked_apps_core::CONFORMANCE_CLAIM))` — `CONFORMANCE_CLAIM == "conformance_claim"`. Keyed by `synthetic_symbol(CONFORMANCE_CLAIM, &claim.claim_id)`; the full `ConformanceClaim` is the metadata.
- **the link** → one native **`EdgeKind::Governs`** edge per participating policy, `policy → claim` (source = the governing policy symbol, target = the claim symbol). The claim node **is** the evidence on the shared graph (see ADR-0001).

## Modules

- **`domain.rs`** — the governance vocabulary and its projection. `Policy`, `Effect` (`Deny` / `AllowWithConditions` / `Allow`), `Severity` (`High` / `Medium` / `Low`, with `rank()` for precedence), `Trigger` (`contains: Option<String>`, a regex over the canonical context JSON; `None` ⇒ always fires once phase-selected). Implements `ToNode` + `FromNode` for the lossless `Node` round-trip.
- **`engine.rs`** — the evaluation loop: `register_policy`, `select`, `decide`, `conform`, plus the claim ↔ node projection (`claim_symbol` / `claim_to_node` / `claim_from_node`) and the `EVALUATOR_IDENTITY` / `EV_CONFORMANCE_RECORDED_LITERAL` constants.

## The evaluation loop

```text
  register_policy ─► Node(Other("policy"))                          (shared estate store)
  SELECT ─► by applies_to(phase) ─► DECIDE ─► ConformanceClaim ─► CONFORM ─► Node + Governs edge
            (index-only, no model)   (deterministic, deny-dominates)          (+ coarse fire-and-forget event)
```

1. **`register_policy(store, policy)`** — upsert the policy node (`begin_batch → upsert_nodes → commit_batch`). Idempotent: re-registering the same id overwrites it on its stable synthetic symbol.
2. **SELECT (`select`)** — the index-only fast lane. A `SymbolQuery { kinds: [Other(POLICY)] }` loads only policy nodes, then retains those whose `applies_to` includes the phase. No FTS, no traversal, no model; returned in deterministic id order. (`scope` and `context` are accepted for signature parity; the fast lane keys on `phase` only — overlay/memory enrichment is a future slow lane, ADR-0002.)
3. **DECIDE (`decide`)** — deterministic, **no model on the hot path**. Triggers are evaluated against the canonical context JSON (a bad regex fails *closed* — no fire); fired policies are ordered by precedence (severity desc, then id asc). **Deny dominates**: any fired `Effect::Deny` ⇒ `Decision::Deny` (and obligations are *not* collected); otherwise the obligations of every fired `Effect::AllowWithConditions` are unioned ⇒ `Decision::AllowWithConditions`, else `Decision::Allow`. The `claim_id` is a sha256 of `(scope, phase, decision, evaluated_context_ref)` — same inputs ⇒ same claim, so it is re-derivable and attestable (ADR-0003).
4. **CONFORM (`conform`)** — upsert the claim node + one `policy → claim` `Governs` edge per `policy_id` in a single batch, then emit a **coarse, fire-and-forget** `wicked.governance.conformance_recorded` event (claim id, scope, phase, decision, policy/obligation *counts* only — never the evaluated context payload). A bus failure must not fail the recording; the durable record is the committed claim node.

## Build

```sh
cargo test                                   # unit + round-trip + deny-dominates + conform-edge tests
cargo clippy --all-targets -- -D warnings
```

The decision engine depends only on `regex` (trigger matching) and `sha2` (context fingerprint + claim id); persistence and the bus seam come from `wicked-apps-core` + `wicked-estate`.
