#![cfg(test)]

use super::*;
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::{symbol_short, vec, Env, IntoVal, Symbol, TryFromVal};

const LONG_257: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const LONG_201: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr";

fn hash(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

struct Fixture {
    env: Env,
    admin: Address,
    attestor: Address,
    registry: Address,
    client: VerificationRegistryClient<'static>,
}

fn setup<'a>() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let attestor = Address::generate(&env);
    let registry = env.register(
        VerificationRegistry,
        (admin.clone(), vec![&env, attestor.clone()]),
    );
    // SAFETY: the client borrows `env`, which lives in the returned fixture.
    let client = VerificationRegistryClient::new(&env, &registry);
    Fixture {
        env,
        admin,
        attestor,
        registry,
        client,
    }
}

// --- constructor -----------------------------------------------------------

#[test]
fn constructor_sets_admin_attestors_and_zero_stats() {
    let f = setup();
    assert_eq!(f.client.get_admin(), f.admin);
    assert_eq!(f.client.get_attestors(), vec![&f.env, f.attestor.clone()]);
    assert!(f.client.is_attestor(&f.attestor));
    let s = f.client.stats();
    assert_eq!(s.attestations, 0);
    assert_eq!(s.revocations, 0);
    assert_eq!(s.contracts, 0);
    assert_eq!(s.wasms, 0);
}

#[test]
fn constructor_deduplicates_attestors() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let a = Address::generate(&env);
    let registry = env.register(
        VerificationRegistry,
        (admin.clone(), vec![&env, a.clone(), a.clone()]),
    );
    let client = VerificationRegistryClient::new(&env, &registry);
    assert_eq!(client.get_attestors().len(), 1u32);
}

// --- attest ----------------------------------------------------------------

#[test]
fn attest_records_latest_history_and_stats() {
    let f = setup();
    f.env.ledger().set_timestamp(1_700_000_000_123);
    let contract = Address::generate(&f.env);
    let wasm = hash(&f.env, 1);
    let src = hash(&f.env, 2);
    let log = hash(&f.env, 3);

    let id = f.client.attest(
        &f.attestor,
        &contract,
        &wasm,
        &METHOD_REBUILD,
        &src,
        &String::from_str(&f.env, "https://example.org/source.tar.gz"),
        &log,
        &String::from_str(&f.env, "https://example.org/report.json"),
    );
    assert_eq!(id, 1);

    let latest = f.client.get_latest(&contract).unwrap();
    assert_eq!(latest.id, 1);
    assert_eq!(latest.contract_id, contract);
    assert_eq!(latest.wasm_hash, wasm);
    assert_eq!(latest.method, METHOD_REBUILD);
    assert_eq!(latest.source_sha256, src);
    assert_eq!(
        latest.source_uri,
        String::from_str(&f.env, "https://example.org/source.tar.gz")
    );
    assert_eq!(latest.rebuild_log_sha256, log);
    assert_eq!(
        latest.report_uri,
        String::from_str(&f.env, "https://example.org/report.json")
    );
    assert_eq!(latest.attestor, f.attestor);
    assert_eq!(latest.verified_at, 1_700_000_000_123);
    assert!(!latest.revoked);
    assert_eq!(latest.revoke_reason, String::from_str(&f.env, ""));

    assert_eq!(f.client.get_history(&contract).len(), 1u32);
    assert_eq!(f.client.get_attestation(&1).unwrap().id, 1);

    let s = f.client.stats();
    assert_eq!(s.attestations, 1);
    assert_eq!(s.contracts, 1);
    assert_eq!(s.wasms, 1);
    assert_eq!(s.revocations, 0);
}

#[test]
fn attest_requests_auth_from_the_attestor() {
    let f = setup();
    let contract = Address::generate(&f.env);
    f.client.attest(
        &f.attestor,
        &contract,
        &hash(&f.env, 1),
        &METHOD_BOTH,
        &hash(&f.env, 2),
        &String::from_str(&f.env, "https://example.org/s.tar.gz"),
        &hash(&f.env, 3),
        &String::from_str(&f.env, "https://example.org/r.json"),
    );
    let auths = f.env.auths();
    assert!(auths.len() >= 1);
    assert_eq!(auths.first().unwrap().0, f.attestor);
}

#[test]
fn attest_without_authorization_fails() {
    let f = setup();
    let contract = Address::generate(&f.env);
    // Drop the mocked auths: every require_auth from here on must fail.
    f.env.mock_auths(&[]);
    let res = f.client.try_attest(
        &f.attestor,
        &contract,
        &hash(&f.env, 1),
        &METHOD_REBUILD,
        &hash(&f.env, 2),
        &String::from_str(&f.env, "https://example.org/s.tar.gz"),
        &hash(&f.env, 3),
        &String::from_str(&f.env, "https://example.org/r.json"),
    );
    assert!(res.is_err());
}

#[test]
fn attest_rejects_non_attestor() {
    let f = setup();
    let stranger = Address::generate(&f.env);
    let contract = Address::generate(&f.env);
    let err = f
        .client
        .try_attest(
            &stranger,
            &contract,
            &hash(&f.env, 1),
            &METHOD_REBUILD,
            &hash(&f.env, 2),
            &String::from_str(&f.env, "https://example.org/s.tar.gz"),
            &hash(&f.env, 3),
            &String::from_str(&f.env, "https://example.org/r.json"),
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::NotAttestor);
    assert_eq!(f.client.stats().attestations, 0);
}

#[test]
fn attest_rejects_invalid_method() {
    let f = setup();
    let contract = Address::generate(&f.env);
    for method in [0u32, 4u32, 255u32] {
        let err = f
            .client
            .try_attest(
                &f.attestor,
                &contract,
                &hash(&f.env, 1),
                &method,
                &hash(&f.env, 2),
                &String::from_str(&f.env, "https://example.org/s.tar.gz"),
                &hash(&f.env, 3),
                &String::from_str(&f.env, "https://example.org/r.json"),
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err, Error::InvalidMethod);
    }
}

#[test]
fn attest_rejects_bad_uris_and_zero_hashes() {
    let f = setup();
    let contract = Address::generate(&f.env);
    let empty = String::from_str(&f.env, "");
    let ok = String::from_str(&f.env, "https://example.org/x");
    let long_str = soroban_sdk::String::from_str(&f.env, LONG_257);
    let zero = BytesN::from_array(&f.env, &[0u8; 32]);

    // empty source_uri
    let err = f
        .client
        .try_attest(
            &f.attestor,
            &contract,
            &hash(&f.env, 1),
            &METHOD_REBUILD,
            &hash(&f.env, 2),
            &empty,
            &hash(&f.env, 3),
            &ok,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::InvalidUri);

    // empty report_uri
    let err = f
        .client
        .try_attest(
            &f.attestor,
            &contract,
            &hash(&f.env, 1),
            &METHOD_REBUILD,
            &hash(&f.env, 2),
            &ok,
            &hash(&f.env, 3),
            &empty,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::InvalidUri);

    // source_uri too long
    let err = f
        .client
        .try_attest(
            &f.attestor,
            &contract,
            &hash(&f.env, 1),
            &METHOD_REBUILD,
            &hash(&f.env, 2),
            &long_str,
            &hash(&f.env, 3),
            &ok,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::InvalidUri);

    // zero wasm hash
    let err = f
        .client
        .try_attest(
            &f.attestor,
            &contract,
            &zero,
            &METHOD_REBUILD,
            &hash(&f.env, 2),
            &ok,
            &hash(&f.env, 3),
            &ok,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::InvalidUri);

    // zero source hash
    let err = f
        .client
        .try_attest(
            &f.attestor,
            &contract,
            &hash(&f.env, 1),
            &METHOD_REBUILD,
            &zero,
            &ok,
            &hash(&f.env, 3),
            &ok,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::InvalidUri);

    // zero log hash
    let err = f
        .client
        .try_attest(
            &f.attestor,
            &contract,
            &hash(&f.env, 1),
            &METHOD_REBUILD,
            &hash(&f.env, 2),
            &ok,
            &zero,
            &ok,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::InvalidUri);
}

#[test]
fn newer_attestation_becomes_latest_and_history_keeps_all() {
    let f = setup();
    let contract = Address::generate(&f.env);
    let src_uri = String::from_str(&f.env, "https://example.org/s.tar.gz");
    let rep_uri = String::from_str(&f.env, "https://example.org/r.json");

    let id1 = f.client.attest(
        &f.attestor,
        &contract,
        &hash(&f.env, 1),
        &METHOD_REBUILD,
        &hash(&f.env, 2),
        &src_uri,
        &hash(&f.env, 3),
        &rep_uri,
    );
    let id2 = f.client.attest(
        &f.attestor,
        &contract,
        &hash(&f.env, 9),
        &METHOD_BOTH,
        &hash(&f.env, 8),
        &src_uri,
        &hash(&f.env, 7),
        &rep_uri,
    );
    assert_eq!(id1, 1);
    assert_eq!(id2, 2);

    let latest = f.client.get_latest(&contract).unwrap();
    assert_eq!(latest.id, 2);
    assert_eq!(latest.wasm_hash, hash(&f.env, 9));

    let hist = f.client.get_history(&contract);
    assert_eq!(hist.len(), 2u32);
    assert_eq!(hist.get_unchecked(0).id, 1);
    assert_eq!(hist.get_unchecked(1).id, 2);

    // same contract, two wasm hashes → contracts=1, wasms=2
    let s = f.client.stats();
    assert_eq!(s.attestations, 2);
    assert_eq!(s.contracts, 1);
    assert_eq!(s.wasms, 2);
}

#[test]
fn stats_count_distinct_contracts_and_wasms() {
    let f = setup();
    let c1 = Address::generate(&f.env);
    let c2 = Address::generate(&f.env);
    let shared_wasm = hash(&f.env, 5);
    let uri = String::from_str(&f.env, "https://example.org/x");
    let log = hash(&f.env, 6);
    // Two contracts sharing one wasm hash.
    f.client
        .attest(&f.attestor, &c1, &shared_wasm, &METHOD_REBUILD, &hash(&f.env, 1), &uri, &log, &uri);
    f.client
        .attest(&f.attestor, &c2, &shared_wasm, &METHOD_REBUILD, &hash(&f.env, 1), &uri, &log, &uri);
    let s = f.client.stats();
    assert_eq!(s.attestations, 2);
    assert_eq!(s.contracts, 2);
    assert_eq!(s.wasms, 1);

    // Same contract again with a new wasm.
    f.client
        .attest(&f.attestor, &c1, &hash(&f.env, 7), &METHOD_REBUILD, &hash(&f.env, 1), &uri, &log, &uri);
    let s = f.client.stats();
    assert_eq!(s.attestations, 3);
    assert_eq!(s.contracts, 2);
    assert_eq!(s.wasms, 2);
}

// --- revoke ----------------------------------------------------------------

#[test]
fn revoke_marks_attestation_and_updates_stats() {
    let f = setup();
    let contract = Address::generate(&f.env);
    let uri = String::from_str(&f.env, "https://example.org/x");
    let id = f.client.attest(
        &f.attestor,
        &contract,
        &hash(&f.env, 1),
        &METHOD_REBUILD,
        &hash(&f.env, 2),
        &uri,
        &hash(&f.env, 3),
        &uri,
    );
    let other = Address::generate(&f.env);
    f.client.add_attestor(&f.admin, &other);
    f.client
        .revoke(&other, &id, &String::from_str(&f.env, "superseded by v2"));

    let att = f.client.get_attestation(&id).unwrap();
    assert!(att.revoked);
    assert_eq!(
        att.revoke_reason,
        String::from_str(&f.env, "superseded by v2")
    );
    // Latest still points at the revoked record until replaced.
    let latest = f.client.get_latest(&contract).unwrap();
    assert!(latest.revoked);
    assert_eq!(f.client.stats().revocations, 1);
    // History keeps the record.
    assert_eq!(f.client.get_history(&contract).len(), 1u32);
}

#[test]
fn revoke_rejects_non_attestor_unknown_id_double_revoke_and_long_reason() {
    let f = setup();
    let contract = Address::generate(&f.env);
    let uri = String::from_str(&f.env, "https://example.org/x");
    let id = f.client.attest(
        &f.attestor,
        &contract,
        &hash(&f.env, 1),
        &METHOD_REBUILD,
        &hash(&f.env, 2),
        &uri,
        &hash(&f.env, 3),
        &uri,
    );

    let stranger = Address::generate(&f.env);
    let err = f
        .client
        .try_revoke(&stranger, &id, &String::from_str(&f.env, "x"))
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::NotAttestor);

    let err = f
        .client
        .try_revoke(&f.attestor, &999u64, &String::from_str(&f.env, "x"))
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::NotFound);

    let long_reason = String::from_str(&f.env, LONG_201);
    let err = f
        .client
        .try_revoke(&f.attestor, &id, &long_reason)
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::InvalidUri);

    f.client
        .revoke(&f.attestor, &id, &String::from_str(&f.env, "first"));
    let err = f
        .client
        .try_revoke(&f.attestor, &id, &String::from_str(&f.env, "second"))
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::AlreadyRevoked);
    assert_eq!(f.client.stats().revocations, 1);
}

// --- attestor admin --------------------------------------------------------

#[test]
fn admin_can_add_and_remove_attestors() {
    let f = setup();
    let newbie = Address::generate(&f.env);
    assert!(!f.client.is_attestor(&newbie));
    f.client.add_attestor(&f.admin, &newbie);
    assert!(f.client.is_attestor(&newbie));
    assert_eq!(f.client.get_attestors().len(), 2u32);

    // Adding the same attestor twice is a no-op.
    f.client.add_attestor(&f.admin, &newbie);
    assert_eq!(f.client.get_attestors().len(), 2u32);

    // The new attestor can attest.
    let contract = Address::generate(&f.env);
    let uri = String::from_str(&f.env, "https://example.org/x");
    let id = f.client.attest(
        &newbie,
        &contract,
        &hash(&f.env, 1),
        &METHOD_REBUILD,
        &hash(&f.env, 2),
        &uri,
        &hash(&f.env, 3),
        &uri,
    );
    assert_eq!(id, 1);
    f.client
        .revoke(&newbie, &id, &String::from_str(&f.env, "testing revocation"));
    assert!(f.client.get_attestation(&1).unwrap().revoked);

    // Removed attestor can no longer attest or revoke.
    f.client.remove_attestor(&f.admin, &newbie);
    assert!(!f.client.is_attestor(&newbie));
    assert_eq!(f.client.get_attestors().len(), 1u32);
    let err = f
        .client
        .try_attest(
            &newbie,
            &contract,
            &hash(&f.env, 1),
            &METHOD_REBUILD,
            &hash(&f.env, 2),
            &uri,
            &hash(&f.env, 3),
            &uri,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::NotAttestor);

    // Removing a non-attestor → NotFound.
    let err = f
        .client
        .try_remove_attestor(&f.admin, &newbie)
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::NotFound);
}

#[test]
fn only_admin_can_manage_attestors() {
    let f = setup();
    let not_admin = Address::generate(&f.env);
    let target = Address::generate(&f.env);

    let err = f
        .client
        .try_add_attestor(&not_admin, &target)
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::Unauthorized);

    let err = f
        .client
        .try_remove_attestor(&not_admin, &f.attestor)
        .unwrap_err()
        .unwrap();
    assert_eq!(err, Error::Unauthorized);

    assert!(!f.client.is_attestor(&target));
    assert!(f.client.is_attestor(&f.attestor));
}

// --- queries / recency -----------------------------------------------------

#[test]
fn unknown_contract_queries_are_empty() {
    let f = setup();
    let unknown = Address::generate(&f.env);
    assert_eq!(f.client.get_latest(&unknown), None);
    assert_eq!(f.client.get_history(&unknown).len(), 0u32);
    assert_eq!(f.client.get_attestation(&42u64), None);
    assert_eq!(f.client.list_recent(&10).len(), 0u32);
}

#[test]
fn list_recent_is_newest_first_and_respects_limit_and_cap() {
    let f = setup();
    let contract = Address::generate(&f.env);
    let uri = String::from_str(&f.env, "https://example.org/x");
    let total = RECENT_CAP + 7;
    for i in 0..total {
        let wasm = BytesN::from_array(&f.env, &[1u8; 32]);
        let _ = i;
        f.client.attest(
            &f.attestor,
            &contract,
            &wasm,
            &METHOD_REBUILD,
            &hash(&f.env, 2),
            &uri,
            &hash(&f.env, 3),
            &uri,
        );
    }
    let recent = f.client.list_recent(&3);
    assert_eq!(recent.len(), 3u32);
    assert_eq!(recent.get_unchecked(0).id, total as u64);
    assert_eq!(recent.get_unchecked(2).id, (total - 2) as u64);

    // Asking for more than RECENT_CAP returns at most RECENT_CAP items.
    let all = f.client.list_recent(&1000);
    assert_eq!(all.len(), RECENT_CAP);
    assert_eq!(all.get_unchecked(0).id, total as u64);
    assert_eq!(
        all.get_unchecked(RECENT_CAP - 1).id,
        (total - RECENT_CAP + 1) as u64
    );

    // limit = 0 → empty.
    assert_eq!(f.client.list_recent(&0).len(), 0u32);

    // Full history still holds every attestation.
    assert_eq!(f.client.get_history(&contract).len(), total);
}

#[test]
fn event_is_emitted_on_attest_and_revoke() {
    let f = setup();
    let contract = Address::generate(&f.env);
    let uri = String::from_str(&f.env, "https://example.org/x");
    let wasm = hash(&f.env, 1);
    let id = f.client.attest(
        &f.attestor,
        &contract,
        &wasm,
        &METHOD_REBUILD,
        &hash(&f.env, 2),
        &uri,
        &hash(&f.env, 3),
        &uri,
    );

    // `events().all()` returns the events of the last invocation: the attest.
    let topics: soroban_sdk::Vec<soroban_sdk::Val> = vec![
        &f.env,
        symbol_short!("attest").into_val(&f.env),
        contract.clone().into_val(&f.env),
    ];
    let data: soroban_sdk::Val =
        (id, wasm.clone(), METHOD_REBUILD, f.attestor.clone()).into_val(&f.env);
    let expected: soroban_sdk::Vec<(Address, soroban_sdk::Vec<soroban_sdk::Val>, soroban_sdk::Val)> =
        vec![&f.env, (f.registry.clone(), topics, data)];
    assert_eq!(f.env.events().all(), expected);

    f.client
        .revoke(&f.attestor, &id, &String::from_str(&f.env, "bye"));
    let topics: soroban_sdk::Vec<soroban_sdk::Val> = vec![
        &f.env,
        symbol_short!("revoke").into_val(&f.env),
        contract.clone().into_val(&f.env),
    ];
    let data: soroban_sdk::Val = (id, f.attestor.clone()).into_val(&f.env);
    let expected: soroban_sdk::Vec<(Address, soroban_sdk::Vec<soroban_sdk::Val>, soroban_sdk::Val)> =
        vec![&f.env, (f.registry.clone(), topics, data)];
    assert_eq!(f.env.events().all(), expected);
}
