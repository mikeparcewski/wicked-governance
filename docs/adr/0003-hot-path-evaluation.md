# ADR-0003 — Evaluation is deterministic and runs on a cheap fast lane

> **Status: Implemented (2026-06-24)** — deterministic, no model on the decision path.

**Status:** Accepted (design). **Date:** 2026-06-23.

## Context

`governance:evaluate` is meant to run for a *plan*, a *task*, and — critically — a *single tool-call*, potentially as a `PreToolUse` hook on every tool invocation. Two hard constraints follow: it must be **fast** (a hook in the agent's critical path) and it must be **reproducible** (a governance decision that changes run-to-run is not governance). A model call per tool-call would violate both (latency + nondeterminism + token/$ burn).

## Decision

1. **No model call on the decision path.** Selection is index + graph + recall; the decision engine is deterministic precedence logic over the selected policies (`deny` dominates; `severity` then `refines`/`supersedes` ordering; obligations merged). The same context yields the same decision — re-derivable, attestable.
2. **Fast lane / slow lane.** The fast lane answers from the local `policy_index` (`applies_to` match) in ~µs–low-ms — enough to gate a tool-call. Overlay/memory enrichment runs on the **slow lane** to refine selection for plans/tasks and to warm the index; it never blocks the hot path.
3. **Model only off the critical path.** Authoring policies (`policy-author`) and judging conformance (`conformance-attester`) use models — but those are not the hot path, and the attester is independent (gated-delivery).

## Consequences

- ➕ Usable as a pre-tool hook; decisions are reproducible and cheap to attest.
- ➕ Token/context burden ≈ 0 on the hot path (no LLM round-trip).
- ➖ Fast-lane selection can miss a semantically-relevant policy that only the overlay would surface. Mitigation: slow-lane warms `applies_to` projections so repeat contexts get the benefit; misses are logged as `search_miss` for review.
- ➖ Deterministic precedence can't resolve genuinely novel conflicts — those escalate (an `unclear` obligation: `require:human-approval`) rather than guess.

## Falsifier

Benchmark gate: p95 fast-lane `evaluate` over a representative policy set must stay under the hook budget (target ~tens of ms). If it can't, the pre-tool-hook use case is dropped and governance becomes plan/task-only — a material scope cut that must be surfaced, not hidden.
