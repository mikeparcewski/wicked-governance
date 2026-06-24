// EvidencePort seam (BUILD-SPINE §3.2; ARCHITECTURE §5; ADR-0001).
// Governance ⇄ evidence adapter. Batch A wires the DEFAULT adapter = wicked-vault.
// The policy text is the frozen `criteria`; the full conformance claim (the eval
// trace) is the `payload` (artifact). Governance embeds no tamper-evidence — it
// shells out to wicked-vault, which does the hashing/attestation/contracts.

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The conformance claim handed across the seam. The policy text is the frozen
 * `criteria`; the evaluation trace is referenced by `evaluated_context_ref`.
 *
 * @typedef {Object} ConformanceClaim
 * @property {string} claim_id
 * @property {string} scope
 * @property {string} phase
 * @property {string[]} policy_ids
 * @property {"allow"|"deny"|"allow_with_conditions"} decision
 * @property {string[]} obligations
 * @property {string} evaluated_context_ref
 * @property {string} criteria               Frozen acceptance criteria (the policy text).
 * @property {string} evaluator_identity
 * @property {string} evaluated_at           ISO-8601 timestamp.
 */

/** The exact method set the seam must expose (asserted by the contract test). */
export const EVIDENCE_PORT_METHODS = ["record", "verify", "attest", "crossCheck"];

const VAULT_SOURCE = "wicked-governance";
const VAULT_ACTOR = "wicked-governance";

/**
 * Run a wicked-vault subcommand and return parsed JSON + exit code.
 * Shells `npx wicked-vault <args>` (resolves the installed vault). Adds `--cwd`
 * when a vault root is supplied (used to isolate the E2E test's vault).
 * @param {string[]} args
 * @param {{ cwd?: string }} opts
 * @returns {{ ok: boolean, exitCode: number, json: any, stdout: string, stderr: string }}
 */
function runVault(args, opts = {}) {
  const full = opts.cwd ? [...args, "--cwd", opts.cwd] : args;
  const r = spawnSync("npx", ["wicked-vault", ...full], {
    encoding: "utf8",
    // Disable optional bus emission so the adapter has no side effects beyond the vault.
    env: { ...process.env, WICKED_VAULT_NO_BUS: "1" },
  });
  if (r.error) {
    throw new Error(`wicked-vault spawn failed: ${r.error.message}`);
  }
  let json = null;
  const stdout = r.stdout || "";
  try {
    json = JSON.parse(stdout);
  } catch {
    // Non-JSON stdout — leave json null; callers decide whether that's fatal.
  }
  return { ok: r.status === 0, exitCode: r.status ?? -1, json, stdout, stderr: r.stderr || "" };
}

/**
 * EvidencePort — record/verify/attest/crossCheck over a conformance claim.
 * Default adapter = wicked-vault (ADR-0001).
 *
 * @param {{ vaultCwd?: string }} [opts]  vaultCwd roots the vault at a dir (test isolation).
 */
export class EvidencePort {
  constructor(opts = {}) {
    this.vaultCwd = opts.vaultCwd;
  }

  /**
   * Record the conformance claim as vault evidence.
   * The policy `criteria` becomes the frozen acceptance criteria; the full claim
   * (the eval trace) becomes the artifact payload.
   * @param {ConformanceClaim} claim
   * @returns {{ evidence_id: string, recorded_via: string }}
   */
  record(claim) {
    if (!claim || typeof claim !== "object") throw new Error("record requires a claim object");
    // Write the full claim (the eval trace) to a temp file as the --artifact payload.
    const dir = mkdtempSync(join(tmpdir(), "wg-claim-"));
    const tracefile = join(dir, `${claim.claim_id || "claim"}.json`);
    try {
      writeFileSync(tracefile, JSON.stringify(claim, null, 2) + "\n", "utf8");
      const criteria = claim.criteria && claim.criteria.length ? claim.criteria : "(no policy criteria)";
      const r = runVault(
        [
          "record",
          "--scope", String(claim.scope ?? "unknown"),
          "--phase", String(claim.phase ?? "unknown"),
          "--claim", String(claim.claim_id ?? "claim"),
          "--kind", "conformance",
          "--source", VAULT_SOURCE,
          "--criteria", criteria,
          "--artifact", tracefile,
          "--actor", VAULT_ACTOR,
        ],
        { cwd: this.vaultCwd },
      );
      if (!r.ok || !r.json || !r.json.id) {
        throw new Error(
          `wicked-vault record failed (exit ${r.exitCode}): ${r.stderr || r.stdout || "no output"}`,
        );
      }
      // vault returns `id`; the port contract names it `evidence_id`.
      return { evidence_id: r.json.id, recorded_via: "wicked-vault" };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Deterministically re-derive a recorded artifact's integrity (CI-safe).
   * @param {string} evidenceId
   * @returns {{ hash_ok: boolean, status: string }}
   */
  verify(evidenceId) {
    if (!evidenceId) throw new Error("verify requires an evidence_id");
    const r = runVault(["verify", String(evidenceId)], { cwd: this.vaultCwd });
    // verify prints JSON even on failure; trust the parsed payload, fall back to exit code.
    const json = r.json || {};
    return {
      hash_ok: json.hash_ok === true,
      status: typeof json.status === "string" ? json.status : r.ok ? "pass" : "error",
    };
  }

  /**
   * Record an INDEPENDENT judgment over the evidence (evaluator ≠ creator).
   * Thin wrapper over `wicked-vault attest`. The independent judge (a separate
   * agent — see ARCHITECTURE §4 conformance-attester) supplies opinion/rationale/
   * evaluator; governance only relays them across the seam.
   * @param {string} evidenceId
   * @param {{ opinion?: "pass"|"reject"|"unclear", rationale?: string, evaluator?: string }} [opinion]
   * @returns {{ attestation_id: string }}
   */
  attest(evidenceId, opinion = {}) {
    if (!evidenceId) throw new Error("attest requires an evidence_id");
    const op = opinion.opinion || "unclear";
    const rationale = opinion.rationale || "(no rationale provided)";
    const evaluator = opinion.evaluator || "conformance-attester";
    const r = runVault(
      [
        "attest", String(evidenceId),
        "--opinion", op,
        "--rationale", rationale,
        "--evaluator", evaluator,
      ],
      { cwd: this.vaultCwd },
    );
    if (!r.ok || !r.json) {
      throw new Error(`wicked-vault attest failed (exit ${r.exitCode}): ${r.stderr || r.stdout}`);
    }
    // vault stamps an attestation id/hash; surface whatever id field it returns.
    return { attestation_id: r.json.attestation_id || r.json.id || r.json.envelope_hash || "" };
  }

  /**
   * Mechanical contract verdict over (scope, phase). Thin wrapper over
   * `wicked-vault cross-check`; exit 0 ⇒ PASS.
   * @param {string} scope
   * @param {string} phase
   * @returns {"PASS"|"REJECT"|"ERROR"}
   */
  crossCheck(scope, phase) {
    const r = runVault(
      ["cross-check", "--scope", String(scope), "--phase", String(phase)],
      { cwd: this.vaultCwd },
    );
    if (r.json && typeof r.json.verdict === "string") {
      const v = r.json.verdict.toUpperCase();
      if (v === "PASS" || v === "REJECT" || v === "ERROR") return v;
    }
    // Fall back to the exit-code gate signal (0 = PASS).
    return r.ok ? "PASS" : "REJECT";
  }
}
