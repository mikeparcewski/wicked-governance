#!/usr/bin/env node
// wicked-governance CLI dispatcher.
// Batch A wires the governance loop: register → evaluate → conform.
// stdlib only (no runtime deps). Parses `<action> --param k=v`, `--key=value`,
// and `--file <path>` flags. JSON out, one object per line.

import { readFileSync } from "node:fs";

import { registerPolicy, listPolicies } from "../lib/store.mjs";
import { select } from "../lib/select.mjs";
import { decide } from "../lib/decide.mjs";
import { EvidencePort } from "../lib/evidence-port.mjs";

const APP = "wicked-governance";
const VERSION = "0.1.0";

/**
 * Parse argv into { action, params, flags }.
 *  - `--param k=v` (repeatable) → params[k] = v
 *  - `--key=value`              → params[key] = value
 *  - `--key value`              → flags[key] = value   (for --file, --claim-file, --data-dir, --vault-cwd, --scope, --phase)
 *  - `--key`                    → flags[key] = true
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const [action, ...rest] = argv;
  const params = {};
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (tok === "--param") {
      const kv = rest[++i];
      if (kv && kv.includes("=")) {
        const idx = kv.indexOf("=");
        params[kv.slice(0, idx)] = kv.slice(idx + 1);
      }
    } else if (tok && tok.startsWith("--") && tok.includes("=")) {
      const idx = tok.indexOf("=");
      params[tok.slice(2, idx)] = tok.slice(idx + 1);
    } else if (tok && tok.startsWith("--")) {
      const key = tok.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { action, params, flags };
}

/** Write a JSON line to stdout (cross-platform: no echo/printf). */
function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Coerce `--param` strings into a policy object (applies_to/obligations are comma lists). */
function paramsToPolicy(params) {
  const p = { ...params };
  if (typeof p.applies_to === "string") p.applies_to = p.applies_to.split(",").map((s) => s.trim()).filter(Boolean);
  if (typeof p.obligations === "string") p.obligations = p.obligations.split(",").map((s) => s.trim()).filter(Boolean);
  if (typeof p.trigger_contains === "string") {
    p.trigger = { contains: p.trigger_contains };
    delete p.trigger_contains;
  }
  return p;
}

function main() {
  const { action, params, flags } = parseArgs(process.argv.slice(2));
  const dataDir = typeof flags["data-dir"] === "string" ? flags["data-dir"] : undefined;
  const vaultCwd = typeof flags["vault-cwd"] === "string" ? flags["vault-cwd"] : undefined;

  try {
    if (action === "health") {
      emit({ ok: true, app: APP, version: VERSION });
      process.exit(0);
    }

    // register — write a policy from --file or from --param flags.
    if (action === "register") {
      const policy = typeof flags.file === "string" ? readJsonFile(flags.file) : paramsToPolicy(params);
      const r = registerPolicy(policy, { dataDir });
      emit({ ok: true, app: APP, action, ...r });
      process.exit(0);
    }

    // list — read back the policy index (handy for smoke tests).
    if (action === "list") {
      emit({ ok: true, app: APP, action, policies: listPolicies({ dataDir }) });
      process.exit(0);
    }

    // evaluate — the hot path: select → decide → print the ConformanceClaim.
    if (action === "evaluate") {
      const context = typeof flags.file === "string" ? readJsonFile(flags.file) : {};
      const phase = typeof flags.phase === "string" ? flags.phase : context.phase;
      if (!phase) throw new Error("evaluate requires a phase (in --file context.json or --phase)");
      const scope = typeof flags.scope === "string" ? flags.scope : context.scope;
      const selected = select({ scope, phase, context, dataDir });
      const claim = decide(selected, { ...context, phase }, { scope });
      emit({ ok: true, app: APP, action, claim });
      process.exit(0);
    }

    // conform — record a claim via the EvidencePort; print the evidence_id.
    if (action === "conform") {
      const claimFile = typeof flags["claim-file"] === "string" ? flags["claim-file"] : flags.file;
      if (typeof claimFile !== "string") throw new Error("conform requires --claim-file <claim.json>");
      const claim = readJsonFile(claimFile);
      const port = new EvidencePort({ vaultCwd });
      const r = port.record(claim);
      emit({ ok: true, app: APP, action, ...r });
      process.exit(0);
    }

    emit({ ok: false, app: APP, error: `unknown action: ${action ?? "(none)"}` });
    process.exit(1);
  } catch (e) {
    emit({ ok: false, app: APP, action, error: e.message });
    process.exit(1);
  }
}

main();
