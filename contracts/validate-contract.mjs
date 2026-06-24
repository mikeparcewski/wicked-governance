#!/usr/bin/env node
// Shared contract validator for the four-app set (wicked-governance/-orchestration/-council/-agent).
// Two jobs:
//   1. validateCatalog()  — structural invariants of events.json itself (run in CI / now).
//   2. assertAppConforms({domain, emits, consumes}) — reused by each skeleton's contract test
//      to prove the app only emits/consumes catalog events with matching subdomains.
// Cross-platform: plain Node ESM, no deps. Run: `node validate-contract.mjs`.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const TYPE_RE = /^wicked\.[a-z]+(\.[a-z-]+)+$/; // wicked.<noun>.<verb>; noun may be dotted, verb may be hyphenated

export function loadCatalog(path = join(HERE, "events.json")) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function validateCatalog(cat = loadCatalog()) {
  const errors = [];
  const apps = new Set(cat.apps || []);
  const prefix = cat.subdomain_prefix || {};
  if (!cat.version) errors.push("missing version");
  if (!Array.isArray(cat.events) || cat.events.length === 0) errors.push("no events");
  const seen = new Set();
  for (const e of cat.events || []) {
    if (!TYPE_RE.test(e.type)) errors.push(`bad event type: ${e.type}`);
    if (seen.has(e.type)) errors.push(`duplicate event type: ${e.type}`);
    seen.add(e.type);
    if (!apps.has(e.producer)) errors.push(`${e.type}: unknown producer ${e.producer}`);
    const want = prefix[e.producer];
    if (want && (e.subdomain || "").split(".")[0] !== want)
      errors.push(`${e.type}: subdomain "${e.subdomain}" must start with "${want}." (producer ${e.producer})`);
    for (const c of e.consumers || [])
      if (!apps.has(c)) errors.push(`${e.type}: unknown consumer ${c}`);
  }
  return { ok: errors.length === 0, errors, count: (cat.events || []).length };
}

// Reused by skeleton contract tests. appManifest = { domain, emits:[type...], consumes:[type...] }
export function assertAppConforms(appManifest, cat = loadCatalog()) {
  const errors = [];
  const byType = new Map(cat.events.map((e) => [e.type, e]));
  for (const t of appManifest.emits || []) {
    const e = byType.get(t);
    if (!e) errors.push(`emits off-catalog event: ${t}`);
    else if (e.producer !== appManifest.domain)
      errors.push(`emits ${t} but catalog producer is ${e.producer}, not ${appManifest.domain}`);
  }
  for (const t of appManifest.consumes || [])
    if (!byType.has(t)) errors.push(`consumes off-catalog event: ${t}`);
  return { ok: errors.length === 0, errors };
}

// CLI entry
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = validateCatalog();
  if (r.ok) {
    process.stdout.write(`PASS contract catalog: ${r.count} events, all well-formed\n`);
    process.exit(0);
  }
  process.stdout.write(`FAIL contract catalog:\n  - ${r.errors.join("\n  - ")}\n`);
  process.exit(1);
}
