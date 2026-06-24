// Contract test for the shared event catalog. The pattern each skeleton copies.
// Includes negative cases so the check is provably NOT vacuous (gated-delivery antagonist rule).
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCatalog, assertAppConforms } from "./validate-contract.mjs";

test("catalog is well-formed", () => {
  const r = validateCatalog();
  assert.ok(r.ok, r.errors.join("; "));
  assert.equal(r.count, 18);
});

test("a conforming app passes", () => {
  const r = assertAppConforms({
    domain: "wicked-governance",
    emits: ["wicked.policy.registered", "wicked.conformance.recorded"],
    consumes: ["wicked.phase.ready-for-gate"],
  });
  assert.ok(r.ok, r.errors.join("; "));
});

test("off-catalog emit is rejected (not vacuous)", () => {
  const r = assertAppConforms({ domain: "wicked-governance", emits: ["wicked.bogus.event"], consumes: [] });
  assert.equal(r.ok, false);
});

test("emitting another app's event is rejected", () => {
  const r = assertAppConforms({ domain: "wicked-agent", emits: ["wicked.policy.registered"], consumes: [] });
  assert.equal(r.ok, false);
});

test("consuming an off-catalog event is rejected", () => {
  const r = assertAppConforms({ domain: "wicked-agent", emits: [], consumes: ["wicked.nope.gone"] });
  assert.equal(r.ok, false);
});
