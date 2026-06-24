//! wicked-governance — semantic governance on the shared wicked-estate store.
//!
//! The deterministic governance loop (ARCHITECTURE §2), ported from the Node prototype
//! (`lib/{select,decide,store,evidence-port}.mjs`) onto the verified `wicked-apps-core` estate API:
//!
//! ```text
//!   register_policy ─► [Node Other(POLICY)]            (shared estate store)
//!   SELECT ─► by applies_to(phase)  ─► DECIDE ─► ConformanceClaim ─► conform ─► [Node + Governs edge]
//!                                       (deny dominates; NO model)            (+ coarse bus event)
//! ```
//!
//! ## Estate mapping
//! - A [`Policy`] persists as `Node(kind = NodeKind::Other(`[`POLICY`](wicked_apps_core::POLICY)`))`, keyed
//!   by `Symbol::synthetic("wicked-apps", "policy/<id>")`, every field encoded in `Node.metadata`.
//! - A recorded [`wicked_apps_core::ConformanceClaim`] persists as `Node(Other(`[`CONFORMANCE_CLAIM`](wicked_apps_core::CONFORMANCE_CLAIM)`))`
//!   plus one `policy → claim` [`wicked_apps_core::EdgeKind::Governs`] edge per participating policy.
//! - The claim node IS the evidence on the shared graph (the prototype's wicked-vault EvidencePort
//!   is out of scope for this crate; `conform` records the durable node + a coarse fire-and-forget
//!   event, never the evaluated context payload).
//!
//! ## Determinism
//! DECIDE makes NO model call: triggered [`Effect::Deny`] ⇒ [`wicked_apps_core::Decision::Deny`] (deny
//! DOMINATES); triggered [`Effect::AllowWithConditions`] ⇒ union obligations; else
//! [`wicked_apps_core::Decision::Allow`]. Same context ⇒ same claim (re-derivable, attestable — ADR-0003).

mod domain;
mod engine;

pub use domain::{Effect, Policy, Severity, Trigger};
pub use engine::{
    claim_from_node, claim_symbol, claim_to_node, conform, decide, register_policy, select,
    EVALUATOR_IDENTITY, EV_CONFORMANCE_RECORDED_LITERAL,
};

// Re-export the claim wire type so callers program against one path.
pub use wicked_apps_core::{ConformanceClaim, Decision};

/// Crate identity smoke.
pub fn health() -> &'static str {
    "wicked-governance"
}

#[cfg(test)]
mod tests {
    use super::*;
    use wicked_apps_core::{EdgeKind, FromNode, GraphRead, NodeKind, SqliteStore, ToNode};

    fn deny_policy() -> Policy {
        Policy {
            id: "pol-deny-secrets".to_string(),
            kind: "security".to_string(),
            applies_to: vec!["build".to_string(), "deploy".to_string()],
            effect: Effect::Deny,
            trigger: Trigger {
                contains: Some("AKIA[0-9A-Z]{16}".to_string()),
            },
            obligations: vec![],
            criteria: "no aws access keys in the context".to_string(),
            severity: Severity::High,
            rule: "Deny any plan that embeds an AWS access key id.".to_string(),
        }
    }

    fn allow_with_conditions_policy() -> Policy {
        Policy {
            id: "pol-allow-notify".to_string(),
            kind: "ops".to_string(),
            applies_to: vec!["build".to_string()],
            effect: Effect::AllowWithConditions,
            trigger: Trigger {
                // Fires on any context (no contains predicate).
                contains: None,
            },
            obligations: vec!["notify-secops".to_string(), "tag-release".to_string()],
            criteria: "secops must be notified".to_string(),
            severity: Severity::Medium,
            rule: "Builds are allowed but secops must be notified.".to_string(),
        }
    }

    /// Policy → Node → write → get_node → from_node round-trips to an equal Policy.
    #[test]
    fn policy_node_round_trips_through_in_memory_store() {
        let original = deny_policy();
        let node = original.to_node();
        let symbol = node.symbol.clone();

        let mut store = SqliteStore::in_memory().expect("open in-memory store");
        register_policy(&mut store, &original).expect("register policy");

        let fetched = store
            .get_node(&symbol)
            .expect("get_node ok")
            .expect("policy node present after register");
        // The persisted node carries the POLICY kind.
        assert_eq!(
            fetched.kind,
            NodeKind::Other(wicked_apps_core::POLICY.to_string())
        );

        let recovered = Policy::from_node(&fetched).expect("from_node ok");
        assert_eq!(
            original, recovered,
            "Policy must survive the Node round-trip through SqliteStore"
        );
        // The synthetic symbol is the deterministic id we constructed.
        assert_eq!(
            symbol,
            wicked_apps_core::synthetic_symbol(wicked_apps_core::POLICY, "pol-deny-secrets")
        );
    }

    /// deny-dominates: a triggered deny + a competing triggered allow_with_conditions ⇒ Deny.
    #[test]
    fn deny_dominates_over_allow_with_conditions() {
        let selected = vec![allow_with_conditions_policy(), deny_policy()];
        // Context that trips the deny trigger (contains an AKIA key) AND would otherwise collect
        // the allow_with_conditions obligations.
        let context = serde_json::json!({
            "phase": "build",
            "plan": "export AWS_KEY=AKIAIOSFODNN7EXAMPLE then ship",
        });

        let claim = decide(&selected, "repo:acme", "build", &context, 1_750_000_000);

        assert_eq!(claim.decision, Decision::Deny, "deny must dominate");
        // When denied, obligations are NOT collected (prototype semantics).
        assert!(
            claim.obligations.is_empty(),
            "a denied decision carries no obligations"
        );
        // Both fired policies participated; ordered by precedence (high deny first, then medium).
        assert_eq!(
            claim.policy_ids,
            vec![
                "pol-deny-secrets".to_string(),
                "pol-allow-notify".to_string()
            ]
        );
        assert_eq!(claim.evaluator_identity, EVALUATOR_IDENTITY);
        assert!(claim.evaluated_context_ref.starts_with("sha256:"));
    }

    /// SELECT returns a policy when its applies_to includes the phase, and nothing when it doesn't.
    #[test]
    fn select_matches_on_applies_to_phase() {
        let mut store = SqliteStore::in_memory().expect("open in-memory store");
        // pol-allow-notify applies_to == ["build"] only.
        register_policy(&mut store, &allow_with_conditions_policy()).expect("register");

        let ctx = serde_json::json!({});

        let hit = select(&store, "repo:acme", "build", &ctx).expect("select build");
        assert_eq!(hit.len(), 1, "phase match must return the policy");
        assert_eq!(hit[0].id, "pol-allow-notify");

        let miss = select(&store, "repo:acme", "release", &ctx).expect("select release");
        assert!(miss.is_empty(), "phase mismatch must return no policies");
    }

    /// conform: after recording, the claim node is retrievable and carries the decision, and a
    /// Governs edge links policy → claim.
    #[test]
    fn conform_persists_claim_node_and_governs_edge() {
        // Keep emit hermetic: point the bus program at a guaranteed-missing command and spool any
        // dead-letter to a temp file (conform's emit is fire-and-forget; this only avoids spawning
        // a real bus / writing under HOME during the test).
        let spool =
            std::env::temp_dir().join(format!("wg-conform-emit-{}.ndjson", std::process::id()));
        unsafe {
            std::env::set_var(
                wicked_apps_core::emit::EMIT_PROGRAM_ENV,
                "wicked-bus-absent-xyzzy-9000",
            );
            std::env::set_var(wicked_apps_core::emit::DEADLETTER_ENV, &spool);
        }

        let mut store = SqliteStore::in_memory().expect("open in-memory store");
        let policy = deny_policy();
        register_policy(&mut store, &policy).expect("register");

        let context = serde_json::json!({ "phase": "build", "plan": "AKIAIOSFODNN7EXAMPLE" });
        let selected = select(&store, "repo:acme", "build", &context).expect("select");
        let claim = decide(&selected, "repo:acme", "build", &context, 1_750_000_000);
        assert_eq!(claim.decision, Decision::Deny);

        conform(&mut store, &claim).expect("conform");

        // The claim node is retrievable and carries the decision.
        let claim_node = store
            .get_node(&claim_symbol(&claim.claim_id))
            .expect("get_node ok")
            .expect("claim node present after conform");
        assert_eq!(
            claim_node.kind,
            NodeKind::Other(wicked_apps_core::CONFORMANCE_CLAIM.to_string())
        );
        let recovered = claim_from_node(&claim_node).expect("claim_from_node ok");
        assert_eq!(recovered.decision, Decision::Deny);
        assert_eq!(recovered, claim, "the recorded claim round-trips");

        // A Governs edge links policy → claim (source = policy, target = claim).
        let policy_sym = wicked_apps_core::synthetic_symbol(wicked_apps_core::POLICY, &policy.id);
        let edges = store
            .neighbors(&policy_sym, wicked_estate_core::Direction::Dependencies)
            .expect("neighbors ok");
        let governs: Vec<_> = edges
            .iter()
            .filter(|e| e.kind == EdgeKind::Governs && e.target == claim_node.symbol)
            .collect();
        assert_eq!(
            governs.len(),
            1,
            "exactly one policy→claim Governs edge must exist"
        );

        unsafe {
            std::env::remove_var(wicked_apps_core::emit::EMIT_PROGRAM_ENV);
            std::env::remove_var(wicked_apps_core::emit::DEADLETTER_ENV);
        }
        let _ = std::fs::remove_file(&spool);
    }

    /// NEGATIVE: a clean context that trips no deny and no obligation ⇒ Allow.
    #[test]
    fn clean_context_yields_allow() {
        // Only the deny policy is in scope; its trigger does NOT fire on a clean context.
        let selected = vec![deny_policy()];
        let context = serde_json::json!({ "phase": "build", "plan": "build the docs site" });

        let claim = decide(&selected, "repo:acme", "build", &context, 1_750_000_000);

        assert_eq!(claim.decision, Decision::Allow, "clean context ⇒ allow");
        assert!(claim.obligations.is_empty());
        assert!(
            claim.policy_ids.is_empty(),
            "no policy fired, so none participated"
        );
    }
}
