// Declared bus contract for wicked-governance (BUILD-SPINE §3.1; contracts/events.json).
// EMITS = producer events this app publishes; CONSUMES = events it subscribes to.
// The contract test asserts these are a subset of the locked catalog.

export const DOMAIN = "wicked-governance";

/** Producer events emitted by governance. */
export const EMITS = [
  "wicked.policy.registered",
  "wicked.policy.evaluated",
  "wicked.conformance.recorded",
  "wicked.policy.violated",
];

/** Events governance subscribes to (auto-evaluate at orchestration gates). */
export const CONSUMES = ["wicked.phase.ready-for-gate"];
