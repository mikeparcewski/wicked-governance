// SELECT — the index-only fast lane (ADR-0003 §2; ARCHITECTURE §2.1).
// Given {scope, phase, context}, return the policies whose `applies_to` includes
// `phase`. Batch A is the FAST LANE only: a deterministic dir scan + exact-match
// on `applies_to` — microseconds-to-low-ms, no model, no overlay/memory enrichment
// (those are the slow lane, deferred). Each candidate is tagged with provenance so
// callers can see WHY it was selected.

import { listPolicies } from "./store.mjs";

/**
 * Select candidate policies for a phase.
 * @param {{ scope?: string, phase: string, context?: object, dataDir?: string }} args
 * @returns {{ policy: object, provenance: { lane: string, matched_on: string, phase: string } }[]}
 *          bounded candidate set, each tagged with provenance.
 */
export function select({ scope, phase, context, dataDir } = {}) {
  if (!phase || typeof phase !== "string") {
    throw new Error("select requires a phase (string)");
  }
  const all = listPolicies({ dataDir });
  const candidates = [];
  for (const policy of all) {
    const appliesTo = Array.isArray(policy.applies_to) ? policy.applies_to : [];
    if (appliesTo.includes(phase)) {
      candidates.push({
        policy,
        provenance: {
          lane: "fast", // index-only fast lane (ADR-0003); slow-lane enrichment deferred
          matched_on: "applies_to",
          phase,
        },
      });
    }
  }
  // Deterministic order: by id. DECIDE re-orders by severity; this just keeps SELECT stable.
  candidates.sort((a, b) => String(a.policy.id).localeCompare(String(b.policy.id)));
  return candidates;
}
