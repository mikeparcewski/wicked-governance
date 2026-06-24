# wicked-governance

**The semantic governance layer for agents.** Store policies, security rules, architecture constraints, and business rules as first-class knowledge — then ask, in context, *"what governs this plan / task / tool-call, and did we conform?"* — and get back the relevant rules, a decision, and tamper-evident **proof**.

> **Status: design — not built.** This repo currently contains the design (`README`, `ARCHITECTURE`, `docs/adr/`, `docs/REUSE-MAP.md`). No code, no tests, no green to claim. The next gate is a scaffold that compiles + a passing selection benchmark. Falsifier for "this design is sound": if policy *selection* for a single tool-call can't return in ~tens of ms, the hot-path use case fails (see ADR-0003).

---

## Why

Agents today carry policy as prose in a system prompt: unversioned, untyped, unsearched, and unproven. "Don't log secrets," "no cross-domain DB writes," "PII leaves the EU only with consent" — these are real rules with structure, relationships, and an audit obligation. wicked-governance treats them as **governed knowledge**:

- **Store** rules with type and relations (`refines`, `supersedes`, `applies-to`) — not flat text.
- **Select** the *relevant* rules for the work at hand — a plan, a task, or a single tool-call — using the semantic substrate, so the agent isn't handed 400 policies it must re-read every turn.
- **Apply** them: return a decision (`allow` / `deny` / `allow_with_conditions`) and obligations.
- **Prove** conformance: record the decision + evaluation trace as evidence, with the policy itself as the frozen acceptance criteria, and let an independent party attest it.

It does **not** ship its own evidence locker. Policy and evidence are two halves of one loop, kept as separate tools bound by a seam — `wicked-vault` is the default evidence adapter (see ADR-0001).

## Where this fits

| Layer | Tool | Role |
|-------|------|------|
| Semantic substrate | `wicked-knowledge` / `wicked-memory` / `wicked-overlay` | policy bodies + relations, efficacy memory, governed-by edges |
| **Governance** | **wicked-governance** | **select · decide · obligate · record conformance** |
| Evidence | `wicked-vault` (default adapter) | tamper-evident record · verify · independent attest · cross-check |
| Events | `wicked-bus` | `wicked.policy.*`, `wicked.conformance.*` (fire-and-forget) |
| Consumers | `wicked-orchestration`, `wicked-agent` | gate phases / halt on violation using governance verdicts |

Shared contracts live in [`docs/REUSE-MAP.md`](docs/REUSE-MAP.md).

## Install (planned)

```sh
npm i -g wicked-governance        # installs skills + the wicked-governance-call CLI
```

## Quickstart (designed surface)

**Register a policy** (stored as knowledge with typed relations):

```sh
wicked-governance-call register \
  --id sec.no-secrets-in-logs \
  --kind security \
  --applies-to "tool-call:Bash,tool-call:Write" \
  --rule "Never write credentials, tokens, or API keys to logs or stdout." \
  --criteria "no secret-shaped string in captured output" \
  --severity high
```

**Ask what governs an action, in context** (the hot path — designed to be cheap):

```sh
wicked-governance-call evaluate \
  --scope repo:wicked-agent --phase "tool-call:Bash" \
  --context-file ./pending-tool-call.json
# -> { decision, policy_ids[], obligations[], claim_id }
```

**Record conformance with proof** (delegates to the evidence adapter — vault by default):

```sh
wicked-governance-call conform --claim-id <id> --artifact ./evaluation-trace.json
# -> { evidence_id, recorded_via: "wicked-vault" }
```

**As a skill** the agent calls `governance:evaluate` before acting; **as a hook** the same evaluation runs pre-tool-use and can `deny`/inject obligations. Both surfaces, one engine.

## Architecture

See [`ARCHITECTURE.md`](ARCHITECTURE.md). In one breath: a Node tool (mirrors `wicked-brain`/`wicked-testing`) — `skills/` + `agents/` + `lib/*.mjs` + local SQLite for the **decision index and conformance ledger seam**, with policy bodies/relations/efficacy reused from the collection and evidence delegated through the **EvidencePort**.

## Build / test (planned gate)

```sh
npm test                          # node:test
# gate: selection benchmark (p95 < target) · evidence-seam contract tests · cross-platform
```

Nothing is "done" on a claim — prove mechanically, verify independently, cross-check (see `docs/REUSE-MAP.md` §5).

## Roadmap

1. Scaffold (package, CLI dispatcher, schema, skill stubs) — compiles + installs.
2. Policy register/select over knowledge + overlay; selection benchmark.
3. Decision engine (allow/deny/obligations) + `governance:evaluate` skill + pre-tool hook.
4. EvidencePort + vault adapter; `conform` + independent attestation.
5. Orchestration gate integration (`wicked.conformance.recorded` → phase gate).

## License

MIT.
