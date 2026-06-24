// Batch A — Governance loop E2E (BUILD-SPINE §2 batch A).
// Drives the WHOLE flow against REAL wicked-vault (no fakes):
//   register a deny policy → select → decide (deny + allow paths) → conform (vault
//   record) → verify (vault integrity re-derive).
// Isolated + repeatable: a fresh temp data dir for policies and a fresh temp vault
// rooted under the test dir (so it never touches the repo's or a parent vault).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { registerPolicy } from "../lib/store.mjs";
import { select } from "../lib/select.mjs";
import { decide } from "../lib/decide.mjs";
import { EvidencePort } from "../lib/evidence-port.mjs";

const POLICY_ID = "sec.no-secrets-in-logs";
const PHASE = "tool-call:Bash";
const SCOPE = "repo:wicked-governance-test";

let dataDir; // temp dir for policies/<id>.json
let vaultCwd; // temp dir rooted with its own .wicked-vault
let port;

before(() => {
  dataDir = mkdtempSync(join(tmpdir(), "wg-data-"));
  vaultCwd = mkdtempSync(join(tmpdir(), "wg-vault-"));
  // Initialize an isolated vault in vaultCwd so --cwd finds THIS vault (not a parent).
  const init = spawnSync("npx", ["wicked-vault", "init", "--cwd", vaultCwd], {
    encoding: "utf8",
    env: { ...process.env, WICKED_VAULT_NO_BUS: "1" },
  });
  assert.equal(init.status, 0, `vault init failed: ${init.stderr || init.stdout}`);
  port = new EvidencePort({ vaultCwd });

  // Register the deny policy (the canonical Batch A example).
  registerPolicy(
    {
      id: POLICY_ID,
      kind: "security",
      applies_to: [PHASE],
      effect: "deny",
      trigger: { contains: "(?i)(token|api[_-]?key|secret|password)\\s*[=:]" },
      obligations: [],
      criteria: "no secret-shaped string in the command/output",
      severity: "high",
      rule: "Secrets must never appear in shell commands or logs.",
    },
    { dataDir },
  );
});

after(() => {
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  if (vaultCwd) rmSync(vaultCwd, { recursive: true, force: true });
});

test("deny path: a secret-bearing command is denied by the policy", () => {
  const context = { phase: PHASE, command: "export API_KEY=sk-123" };
  const selected = select({ scope: SCOPE, phase: PHASE, context, dataDir });
  assert.equal(selected.length, 1, "the deny policy should be selected for this phase");

  const claim = decide(selected, context, { scope: SCOPE });
  assert.equal(claim.decision, "deny", "secret-shaped command must be denied");
  assert.ok(claim.policy_ids.includes(POLICY_ID), "policy_ids must include the deny policy");
  assert.equal(claim.evaluator_identity, "wicked-governance@0.1.0");
  assert.match(claim.evaluated_context_ref, /^sha256:[0-9a-f]{64}$/);
});

test("conform: record the deny claim in vault, then verify integrity", () => {
  const context = { phase: PHASE, command: "export API_KEY=sk-123" };
  const claim = decide(select({ scope: SCOPE, phase: PHASE, context, dataDir }), context, {
    scope: SCOPE,
  });

  const recorded = port.record(claim);
  assert.equal(recorded.recorded_via, "wicked-vault");
  assert.ok(recorded.evidence_id && recorded.evidence_id.length > 0, "an evidence_id must come back");

  const integrity = port.verify(recorded.evidence_id);
  assert.equal(integrity.hash_ok, true, "vault verify must re-derive hash_ok=true");
  assert.equal(integrity.status, "pass");
});

test("allow path: a benign command is allowed (negative pair)", () => {
  const context = { phase: PHASE, command: "ls -la" };
  const selected = select({ scope: SCOPE, phase: PHASE, context, dataDir });
  assert.equal(selected.length, 1, "the deny policy must still be SELECTED for this phase (else 'allow' is vacuous)");
  const claim = decide(selected, context, { scope: SCOPE });
  assert.equal(claim.decision, "allow", "a benign command must be allowed");
  assert.deepEqual(claim.obligations, []);
});

test("determinism: the same context yields the same claim id + decision", () => {
  const context = { phase: PHASE, command: "export API_KEY=sk-123" };
  const a = decide(select({ scope: SCOPE, phase: PHASE, context, dataDir }), context, { scope: SCOPE });
  const b = decide(select({ scope: SCOPE, phase: PHASE, context, dataDir }), context, { scope: SCOPE });
  assert.equal(a.claim_id, b.claim_id);
  assert.equal(a.decision, b.decision);
  assert.equal(a.evaluated_context_ref, b.evaluated_context_ref);
});
