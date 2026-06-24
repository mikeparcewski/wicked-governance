// JSON-first policy store (ARCHITECTURE §3 — degrade-to-json-only mode).
// Batch A persists policies as `policies/<id>.json` under a data dir (default
// ./.wicked-governance/). No native deps: this is the design's json-only degrade
// path; the SQLite decision index is a later optimization. The index is rebuildable
// from these files (list = read the dir), so losing it never loses a policy.
//
// Policy shape (the projection wicked-knowledge would author; Batch A authors it locally):
//   { id, kind, applies_to:[...], effect:"deny"|"allow_with_conditions"|"allow",
//     trigger:{ contains?:<regex string> }, obligations:[...],
//     criteria:"<text that must hold>", severity:"high"|"medium"|"low", rule:"<prose>" }

import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, isAbsolute } from "node:path";

import { compileContains } from "./decide.mjs";

export const DEFAULT_DATA_DIR = ".wicked-governance";

const VALID_EFFECTS = new Set(["deny", "allow_with_conditions", "allow"]);
const VALID_SEVERITIES = new Set(["high", "medium", "low"]);

/** Resolve the data dir to an absolute path. */
export function resolveDataDir(dataDir = DEFAULT_DATA_DIR) {
  return isAbsolute(dataDir) ? dataDir : join(process.cwd(), dataDir);
}

function policiesDir(dataDir) {
  return join(resolveDataDir(dataDir), "policies");
}

/**
 * Validate a policy object (deterministic; throws on the first problem).
 * Defensive but minimal — Batch A authors policies locally, so we fail loud on
 * a malformed one rather than write garbage into the index.
 * @param {object} policy
 * @returns {object} the normalized policy
 */
export function normalizePolicy(policy) {
  if (!policy || typeof policy !== "object") throw new Error("policy must be an object");
  const { id, kind, effect, severity } = policy;
  if (!id || typeof id !== "string") throw new Error("policy.id is required (string)");
  if (!kind || typeof kind !== "string") throw new Error(`policy ${id}: kind is required`);
  if (!VALID_EFFECTS.has(effect)) {
    throw new Error(`policy ${id}: effect must be one of ${[...VALID_EFFECTS].join("|")}`);
  }
  if (!VALID_SEVERITIES.has(severity)) {
    throw new Error(`policy ${id}: severity must be one of ${[...VALID_SEVERITIES].join("|")}`);
  }
  const applies_to = Array.isArray(policy.applies_to) ? policy.applies_to.slice() : [];
  const obligations = Array.isArray(policy.obligations) ? policy.obligations.slice() : [];
  const trigger = policy.trigger && typeof policy.trigger === "object" ? policy.trigger : {};
  // A `contains` trigger must be a valid regex string — validate at register time so a
  // bad pattern fails on the writer, never on the hot path.
  if (trigger.contains !== undefined) {
    if (typeof trigger.contains !== "string") {
      throw new Error(`policy ${id}: trigger.contains must be a regex string`);
    }
    try {
      compileContains(trigger.contains); // validates, including inline (?i) flag syntax
    } catch (e) {
      throw new Error(`policy ${id}: trigger.contains is not a valid regex: ${e.message}`);
    }
  }
  return {
    id,
    kind,
    applies_to,
    effect,
    trigger,
    obligations,
    criteria: typeof policy.criteria === "string" ? policy.criteria : "",
    severity,
    rule: typeof policy.rule === "string" ? policy.rule : "",
  };
}

/**
 * Register a policy — writes `policies/<id>.json` under the data dir.
 * Deterministic: the file is the canonical JSON of the normalized policy.
 * @param {object} policy
 * @param {{ dataDir?: string }} [opts]
 * @returns {{ id: string, path: string }}
 */
export function registerPolicy(policy, opts = {}) {
  const normalized = normalizePolicy(policy);
  const dir = policiesDir(opts.dataDir);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${normalized.id}.json`);
  // Stable, pretty JSON so the file is diff-friendly and reproducible.
  writeFileSync(path, JSON.stringify(normalized, null, 2) + "\n", "utf8");
  return { id: normalized.id, path };
}

/**
 * List all registered policies (rebuilds the in-memory index from disk).
 * Returns them sorted by id for determinism.
 * @param {{ dataDir?: string }} [opts]
 * @returns {object[]}
 */
export function listPolicies(opts = {}) {
  const dir = policiesDir(opts.dataDir);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const raw = readFileSync(join(dir, name), "utf8");
    try {
      out.push(JSON.parse(raw));
    } catch {
      // Skip an unparseable file rather than crash the whole index read.
    }
  }
  out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return out;
}

/**
 * Read a single policy by id, or null if absent.
 * @param {string} id
 * @param {{ dataDir?: string }} [opts]
 * @returns {object|null}
 */
export function getPolicy(id, opts = {}) {
  const path = join(policiesDir(opts.dataDir), `${id}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}
