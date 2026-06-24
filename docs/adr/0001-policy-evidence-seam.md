# ADR-0001 — Policy and evidence are separate tools bound by a port

> **Status: Amended (2026-06-24)** — shipped without the external vault adapter; the conformance Node on the shared store is the evidence. See README/ARCHITECTURE.

**Status:** Accepted (design). **Date:** 2026-06-23.

## Context

Governance must *record conformance with an evidence locker like wicked-vault (only better)*. The open worry: baking an evidence locker into governance felt wrong ("these feel separate"), but "one can't exist without the other." Both instincts are correct and must be reconciled, not traded off.

## Decision

**Keep them separate; bind them with a port.** Governance defines an **EvidencePort** seam and emits a `ConformanceClaim`; `wicked-vault` is the **default adapter**. Governance embeds no tamper-evidence, no attestation machinery, no contracts.

- The **policy** a context was evaluated against becomes the evidence's **frozen acceptance criteria**.
- The **evaluation trace** (which policies fired, inputs, decision) becomes the evidence **payload**.
- "Did this action conform, with proof?" = a `wicked-vault cross-check` over `(scope, phase)`.
- The independent **attestation** (evaluator ≠ governance) is vault's `attest`, satisfying our gated-delivery rule that the judge is not the creator.

Port surface (full shape in `docs/REUSE-MAP.md` §3.1):

```
record(claim) -> evidence_id
verify(id)    -> integrity        // deterministic, CI-safe
attest(id)    -> opinion          // independent judge
crossCheck(scope, phase) -> PASS | REJECT | ERROR
```

## Why this resolves the worry

They *are* separate — each has a single responsibility and is independently useful (vault records evidence for anything; governance decides policy for anything). The **port is the seam that makes "one can't exist without the other" explicit** rather than fusing them into one tangled store. This is the same lineage as command_iq's `EvidencePort → wicked-vault`. "Only better" = governance adds the *meaning* (the policy is the criteria, the decision is the claim); vault keeps doing the one thing it's excellent at.

## Consequences

- ➕ Swap the adapter (enterprise GRC, a different locker) without touching governance.
- ➕ Vault's tamper-evidence + independent attestation are reused, not re-derived (no drift).
- ➕ Governance stays small and testable; the seam is a contract we can fuzz.
- ➖ A two-tool dance to record conformance (one extra hop). Acceptable — fire-and-forget, and the hop is the audit boundary.
- ➖ Governance depends on *an* adapter being present to prove conformance; it can still *decide* without one (degrade: decision recorded locally, evidence pending).

## Falsifier

If recording a conformance claim through the port can't reuse vault's `record/verify/attest/cross-check` unmodified — i.e. governance has to add its own hashing/attestation to make it work — then the seam is wrong and we revisit (embed vs. extend vault).
