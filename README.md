> **DEPRECATED**: This repository is no longer maintained. Its functionality is superseded by
> [wicked-estate v0.13+](https://github.com/mikeparcewski/wicked-estate). This repository
> will be archived. No further updates will be made.

```
          _      _            _                                                            
__      _(_) ___| | _____  __| |       __ _  _____   _____ _ __ _ __   __ _ _ __   ___ ___ 
\ \ /\ / / |/ __| |/ / _ \/ _` |_____ / _` |/ _ \ \ / / _ \ '__| '_ \ / _` | '_ \ / __/ _ \
 \ V  V /| | (__|   <  __/ (_| |_____| (_| | (_) \ V /  __/ |  | | | | (_| | | | | (_|  __/
  \_/\_/ |_|\___|_|\_\___|\__,_|      \__, |\___/ \_/ \___|_|  |_| |_|\__,_|_| |_|\___\___|
                                      |___/                                                
```

**The semantic governance layer for agents.** Store policies, security rules, architecture constraints, and business rules as first-class graph knowledge — then ask, in context, *"what governs this plan / task / tool-call, and did we conform?"* — and get back the relevant rules, a deterministic decision, and a tamper-evident conformance record.

> **Status:** built · `cargo test` **5 passed** · `clippy -D warnings` clean. Real behavior on the shared estate store. Part of the **wicked-estate universe** (polyrepo — one product per repo). Depends on [`wicked-estate`](../wicked-estate)'s graph store via path locally; pin a published version at release (as `wicked-memory` pins `wicked-estate-core`).

## Architecture (on the estate store)
- A **policy** persists as `Node(NodeKind::Other("policy"))`, every field in `metadata`; a recorded **conformance** is a `Node(Other("conformance_claim"))` linked from each governing policy by a native `Governs` edge.
- **SELECT** by `applies_to(phase)` (index-only fast lane); **DECIDE** is deterministic — **deny dominates**, no model on the hot path, so the same context yields the same `ConformanceClaim` (re-derivable, attestable).
- The claim is the evidence on the shared graph; `conform` records it + a coarse fire-and-forget event.

`ConformanceClaim`/`Decision` come from [`wicked-apps-core`](../wicked-apps-core) (governance produces them; orchestration/agent consume them). See [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`docs/adr/`](docs/adr/).

## Build
```sh
cargo test                                  # 5 passed
cargo clippy --all-targets -- -D warnings
```

## License
MIT.
