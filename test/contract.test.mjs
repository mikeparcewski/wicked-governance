// Phase-1 skeleton contract test (BUILD-SPINE §3.4).
// Proves: (a) declared events conform to the locked catalog; (b) the EvidencePort
// seam exposes exactly the required method set; (c) a known-bad manifest is rejected
// (non-vacuity — the validator can actually fail).

import { test } from "node:test";
import assert from "node:assert/strict";

import { assertAppConforms } from "../contracts/validate-contract.mjs";
import { DOMAIN, EMITS, CONSUMES } from "../lib/events.mjs";
import { EVIDENCE_PORT_METHODS } from "../lib/evidence-port.mjs";

test("declared events conform to the locked catalog", () => {
  const r = assertAppConforms({ domain: DOMAIN, emits: EMITS, consumes: CONSUMES });
  assert.equal(r.ok, true, `contract errors: ${JSON.stringify(r.errors)}`);
});

test("EvidencePort exposes exactly {record, verify, attest, crossCheck}", () => {
  assert.deepEqual(
    new Set(EVIDENCE_PORT_METHODS),
    new Set(["record", "verify", "attest", "crossCheck"]),
  );
});

test("negative: an off-catalog emit is rejected (non-vacuity)", () => {
  const r = assertAppConforms({ domain: DOMAIN, emits: ["wicked.bogus.x"], consumes: [] });
  assert.equal(r.ok, false);
});
