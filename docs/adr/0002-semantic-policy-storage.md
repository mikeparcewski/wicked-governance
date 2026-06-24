# ADR-0002 — Policies are stored as collection knowledge, not a bespoke store

> **Status: Implemented (2026-06-24)** — policies as estate nodes; the overlay/memory enrichment slow-lane is future.

**Status:** Accepted (design). **Date:** 2026-06-23.

## Context

Governance needs to store policies/security rules/architecture/business rules and retrieve the *relevant* ones for a plan, task, or tool-call. The naive path is a new policies table owned by governance. But the estate already has purpose-built engines for exactly this shape of data, and the collection rule is "reuse where smart; don't build a third storage layer."

## Decision

Store policies in the **collection**, keep only a derived **decision index** locally:

- **`wicked-knowledge`** holds policy bodies and **typed relations** (`refines`, `supersedes`, `applies-to`, `derived-from`). This is its exact purpose: curated, citable facts with typed edges. Policies get versioning + provenance for free.
- **`wicked-overlay`** holds `about` cross-edges linking governed nodes (a function, a plan step, a data flow) to the policies that govern them. This enables *"what governs THIS code/task?"* with **zero lexical overlap** — recall a security policy from a code seed.
- **`wicked-memory`** holds policy **efficacy** experientially (which rule fired, what happened, was it effective) with salience/decay, so noisy or never-useful rules sink in ranking over time.
- **Governance owns** a SQLite **`policy_index`** — a fast projection (`applies_to`, `severity`, `kind` → policy) rebuildable from knowledge. Cache, not fork.

## Consequences

- ➕ Selection uses three orthogonal signals (exact `applies-to`, semantic overlay recall, experiential memory) fused — far stronger than keyword match on a flat table.
- ➕ Policy relations (`supersedes`) are first-class — "use the latest, not the deprecated one" is a graph query, not bespoke logic.
- ➕ No storage duplication; knowledge stays the single source of truth.
- ➖ Hard dependency on the collection for full-strength selection. Cold-start (no overlay edges) degrades to index-only `applies-to` matching — stated honestly to callers.
- ➖ Cross-engine reads add latency on the hot path — mitigated by the index fast lane (ADR-0003).

## Falsifier

If policy retrieval quality with the collection is no better than a flat FTS table over policy text (measured on a labelled "which policies govern this context" set), the semantic substrate isn't earning its dependency and we collapse to a local store.
