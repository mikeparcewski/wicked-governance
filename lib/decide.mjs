// DECIDE — the deterministic decision engine (ARCHITECTURE §2.2; ADR-0003).
// NO model call on the decision path. Given the selected policies + the context,
// produce a ConformanceClaim (REUSE-MAP §3.1). The same context yields the same
// decision — re-derivable and attestable.
//
// Logic:
//   - For each selected policy, test its `trigger` against the context.
//     A `contains` trigger is a regex tested over JSON.stringify(context).
//   - A triggered `deny` policy ⇒ decision "deny"  (deny DOMINATES).
//   - A triggered `allow_with_conditions` ⇒ collect its obligations.
//   - Otherwise ⇒ "allow".
//   - Ties / ordering by severity (high > medium > low), then policy id.

import { createHash } from "node:crypto";

export const EVALUATOR_IDENTITY = "wicked-governance@0.1.0";

const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };

/** sha256 of the canonical JSON of any value, as `sha256:<hex>`. */
export function contextRef(value) {
  const json = JSON.stringify(value ?? null);
  return "sha256:" + createHash("sha256").update(json).digest("hex");
}

/**
 * Compile a `trigger.contains` pattern into a JS RegExp.
 * JS RegExp has no inline `(?i)`/`(?m)`/`(?s)` flag syntax (that's PCRE/Python), but
 * policy authors write it that way (the Batch A spec uses `(?i)...`). Translate a
 * leading inline-flag group into JS RegExp flags so policies stay portable.
 * Throws on a genuinely invalid pattern (validated at register time).
 * @param {string} pattern
 * @returns {RegExp}
 */
export function compileContains(pattern) {
  let flags = "";
  let body = pattern;
  const m = /^\(\?([imsux]+)\)/.exec(body);
  if (m) {
    body = body.slice(m[0].length);
    // Map the inline flags JS supports; silently drop x/u-only niceties JS lacks.
    for (const f of m[1]) if ("ims".includes(f) && !flags.includes(f)) flags += f;
  }
  return new RegExp(body, flags);
}

/** Does this policy's trigger fire for the given context? Deterministic. */
function triggers(policy, contextJson) {
  const trigger = policy.trigger || {};
  // No trigger predicates ⇒ the policy always applies (it was already phase-matched
  // by SELECT). This lets a blanket "allow" / obligation policy fire unconditionally.
  if (trigger.contains === undefined) return true;
  let re;
  try {
    re = compileContains(trigger.contains);
  } catch {
    // A malformed regex should have been caught at register time; fail-closed to "no fire".
    return false;
  }
  return re.test(contextJson);
}

/**
 * Order a set of triggered policies by precedence: severity desc, then id asc.
 * Deterministic — drives both the claim's policy_ids order and obligation order.
 */
function byPrecedence(a, b) {
  const sr = (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0);
  if (sr !== 0) return sr;
  return String(a.id).localeCompare(String(b.id));
}

/**
 * Decide a ConformanceClaim from selected policies + context.
 * @param {{ policy: object }[]|object[]} selected  output of select() (or bare policies)
 * @param {object} context  the plan/task/tool-call being evaluated; should carry `phase`
 * @param {{ scope?: string, now?: () => Date, claimId?: string }} [opts]
 * @returns {import("./evidence-port.mjs").ConformanceClaim & { scope: string, phase: string }}
 */
export function decide(selected, context = {}, opts = {}) {
  // Accept either select() output ({policy, provenance}) or bare policy objects.
  const policies = (selected || []).map((s) => (s && s.policy ? s.policy : s)).filter(Boolean);
  const contextJson = JSON.stringify(context ?? null);

  const fired = policies.filter((p) => triggers(p, contextJson)).sort(byPrecedence);

  // Decision: deny dominates; else allow_with_conditions if any obligations; else allow.
  let decision = "allow";
  const obligations = [];
  const denied = fired.some((p) => p.effect === "deny");
  if (denied) {
    decision = "deny";
  } else {
    for (const p of fired) {
      if (p.effect === "allow_with_conditions") {
        for (const o of p.obligations || []) if (!obligations.includes(o)) obligations.push(o);
      }
    }
    if (obligations.length > 0) decision = "allow_with_conditions";
  }

  const policy_ids = fired.map((p) => p.id);
  const criteria = fired
    .map((p) => p.criteria)
    .filter(Boolean)
    .join(" ; ");

  const phase = typeof context.phase === "string" ? context.phase : "";
  const scope = opts.scope || context.scope || "unknown";
  const evaluated_context_ref = contextRef(context);
  const evaluated_at = (opts.now ? opts.now() : new Date()).toISOString();
  // Reproducible claim id: a hash of (scope, phase, context, decision). Same inputs ⇒
  // same id (no random/ulid on the decision path — keeps the whole claim re-derivable).
  const claim_id =
    opts.claimId ||
    createHash("sha256")
      .update(JSON.stringify({ scope, phase, decision, evaluated_context_ref }))
      .digest("hex")
      .slice(0, 26);

  return {
    claim_id,
    scope,
    phase,
    policy_ids,
    decision,
    obligations,
    evaluated_context_ref,
    criteria,
    evaluator_identity: EVALUATOR_IDENTITY,
    evaluated_at,
  };
}
