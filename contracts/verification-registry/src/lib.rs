#![no_std]
//! SourceProof — Verification Registry
//!
//! An append-only, publicly readable on-chain ledger of **source verification
//! attestations** for Soroban contracts.
//!
//! An attestation says: "according to `attestor`, the on-chain Wasm identified by
//! `wasm_hash` (for `contract_id`) was rebuilt byte-for-byte from the source
//! archive whose SHA-256 is `source_sha256`, available at `source_uri`".  The
//! registry itself never checks the build; it records who attested what, when,
//! which verification method was used, and whether the attestation was later
//! revoked.  Anyone can read it straight from Stellar RPC, and anyone can run
//! the open-source `sourceproof` CLI to redo the rebuild check themselves.
//!
//! Storage layout
//! - instance: admin, attestor allow-list, next id, aggregate stats, recent ids
//! - persistent: one entry per attestation, per-contract history index,
//!   per-contract latest pointer, dedupe markers for stats.
//!
//! License: MIT

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, BytesN, Env,
    String, Vec,
};

/// Ledger TTL maintenance: extend when remaining TTL drops below this.
const TTL_THRESHOLD: u32 = 17_280; // ~1 day at 5 s per ledger
/// Extend entries out to this ledger offset when touched.
const TTL_EXTEND: u32 = 518_400; // ~30 days at 5 s per ledger
/// Maximum number of ids kept in the `Recent` index.
pub const RECENT_CAP: u32 = 50;
/// Maximum length (bytes) for `source_uri` and `report_uri`.
pub const MAX_URI_LEN: u32 = 256;
/// Maximum length (bytes) for a revocation reason.
pub const MAX_REASON_LEN: u32 = 200;

/// Verification method recorded in an attestation.
pub const METHOD_REBUILD: u32 = 1;
pub const METHOD_ATTESTATION: u32 = 2;
pub const METHOD_BOTH: u32 = 3;

/// Error codes returned by the registry.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The supplied admin is not the stored admin.
    Unauthorized = 1,
    /// The supplied attestor is not in the allow-list.
    NotAttestor = 2,
    /// `method` is not one of 1=Rebuild, 2=Attestation, 3=Both.
    InvalidMethod = 3,
    /// No attestation or attestor matches the given id / address.
    NotFound = 4,
    /// The attestation was already revoked.
    AlreadyRevoked = 5,
    /// A URI (or reason) is empty or longer than allowed.
    InvalidUri = 6,
}

/// A single source-verification attestation.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attestation {
    /// Monotonic attestation id (starts at 1).
    pub id: u64,
    /// The contract whose Wasm was verified.
    pub contract_id: Address,
    /// SHA-256 of the on-chain Wasm that was verified.
    pub wasm_hash: BytesN<32>,
    /// 1 = independent rebuild, 2 = signed build attestation (SEP-55), 3 = both.
    pub method: u32,
    /// SEP-58 `source_sha256`: SHA-256 of the source archive.
    pub source_sha256: BytesN<32>,
    /// SEP-58 `source_uri`: where the exact source archive can be fetched.
    pub source_uri: String,
    /// SHA-256 of the rebuild verification log / receipt produced by the verifier.
    pub rebuild_log_sha256: BytesN<32>,
    /// URI of the machine-readable verification report.
    pub report_uri: String,
    /// Address that performed the verification and signed this attestation.
    pub attestor: Address,
    /// Ledger timestamp of the attestation (Protocol 30: milliseconds).
    pub verified_at: u64,
    /// True once `revoke` has been called for this attestation.
    pub revoked: bool,
    /// Reason given for the revocation (empty while not revoked).
    pub revoke_reason: String,
}

/// Aggregate counters exposed by `stats`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Stats {
    /// Total attestations ever recorded (including revoked ones).
    pub attestations: u64,
    /// Number of attestations that have been revoked.
    pub revocations: u64,
    /// Number of distinct contract ids attested at least once.
    pub contracts: u64,
    /// Number of distinct Wasm hashes attested at least once.
    pub wasms: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Attestors,
    NextId,
    Stats,
    Recent,
    Attestation(u64),
    Latest(Address),
    History(Address),
    ContractSeen(Address),
    WasmSeen(BytesN<32>),
}

#[contract]
pub struct VerificationRegistry;

fn is_zero(bytes: &BytesN<32>) -> bool {
    let arr = bytes.to_array();
    let mut i = 0;
    while i < 32 {
        if arr[i] != 0 {
            return false;
        }
        i += 1;
    }
    true
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

fn put_attestation(env: &Env, att: &Attestation) {
    let key = DataKey::Attestation(att.id);
    env.storage().persistent().set(&key, att);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn read_admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get::<_, Address>(&DataKey::Admin)
        .expect("registry not initialized")
}

fn read_attestors(env: &Env) -> Vec<Address> {
    env.storage()
        .instance()
        .get::<_, Vec<Address>>(&DataKey::Attestors)
        .unwrap_or_else(|| Vec::new(env))
}

fn read_stats(env: &Env) -> Stats {
    env.storage()
        .instance()
        .get::<_, Stats>(&DataKey::Stats)
        .unwrap_or(Stats {
            attestations: 0,
            revocations: 0,
            contracts: 0,
            wasms: 0,
        })
}

#[allow(deprecated)]
#[contractimpl]
impl VerificationRegistry {
    /// Initialize the registry.
    ///
    /// * `admin` — address allowed to manage the attestor allow-list.
    /// * `attestors` — initial allow-listed attestors (duplicates ignored).
    pub fn __constructor(env: Env, admin: Address, attestors: Vec<Address>) {
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        let mut list: Vec<Address> = Vec::new(&env);
        for a in attestors.iter() {
            if !list.contains(a.clone()) {
                list.push_back(a);
            }
        }
        env.storage().instance().set(&DataKey::Attestors, &list);
        env.storage().instance().set(&DataKey::NextId, &1u64);
        env.storage().instance().set(
            &DataKey::Stats,
            &Stats {
                attestations: 0,
                revocations: 0,
                contracts: 0,
                wasms: 0,
            },
        );
        env.storage().instance().set(&DataKey::Recent, &Vec::<u64>::new(&env));
        bump_instance(&env);
    }

    /// Return the admin address.
    pub fn get_admin(env: Env) -> Address {
        read_admin(&env)
    }

    /// Return the current attestor allow-list.
    pub fn get_attestors(env: Env) -> Vec<Address> {
        read_attestors(&env)
    }

    /// Whether `who` is currently an allow-listed attestor.
    pub fn is_attestor(env: Env, who: Address) -> bool {
        read_attestors(&env).contains(who)
    }

    /// Add `attestor` to the allow-list. Admin only. Idempotent.
    pub fn add_attestor(env: Env, admin: Address, attestor: Address) -> Result<(), Error> {
        admin.require_auth();
        if read_admin(&env) != admin {
            return Err(Error::Unauthorized);
        }
        let mut list = read_attestors(&env);
        if !list.contains(attestor.clone()) {
            list.push_back(attestor.clone());
            env.storage().instance().set(&DataKey::Attestors, &list);
            env.events()
                .publish((symbol_short!("add_att"),), attestor);
        }
        bump_instance(&env);
        Ok(())
    }

    /// Remove `attestor` from the allow-list. Admin only.
    pub fn remove_attestor(env: Env, admin: Address, attestor: Address) -> Result<(), Error> {
        admin.require_auth();
        if read_admin(&env) != admin {
            return Err(Error::Unauthorized);
        }
        let mut list = read_attestors(&env);
        match list.first_index_of(attestor.clone()) {
            Some(i) => {
                list.remove(i);
                env.storage().instance().set(&DataKey::Attestors, &list);
                env.events()
                    .publish((symbol_short!("rem_att"),), attestor);
                bump_instance(&env);
                Ok(())
            }
            None => Err(Error::NotFound),
        }
    }

    /// Record a verification attestation for `contract_id` / `wasm_hash`.
    ///
    /// Requires `attestor.require_auth()` and that `attestor` is allow-listed.
    /// Returns the new attestation id. The newest attestation for a contract
    /// becomes its `latest`; all attestations stay in the contract history.
    #[allow(clippy::too_many_arguments)]
    pub fn attest(
        env: Env,
        attestor: Address,
        contract_id: Address,
        wasm_hash: BytesN<32>,
        method: u32,
        source_sha256: BytesN<32>,
        source_uri: String,
        rebuild_log_sha256: BytesN<32>,
        report_uri: String,
    ) -> Result<u64, Error> {
        attestor.require_auth();
        if !read_attestors(&env).contains(attestor.clone()) {
            return Err(Error::NotAttestor);
        }
        if !(METHOD_REBUILD..=METHOD_BOTH).contains(&method) {
            return Err(Error::InvalidMethod);
        }
        if source_uri.len() == 0
            || source_uri.len() > MAX_URI_LEN
            || report_uri.len() == 0
            || report_uri.len() > MAX_URI_LEN
        {
            return Err(Error::InvalidUri);
        }
        if is_zero(&wasm_hash) || is_zero(&source_sha256) || is_zero(&rebuild_log_sha256) {
            return Err(Error::InvalidUri);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get::<_, u64>(&DataKey::NextId)
            .unwrap_or(1);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));

        let att = Attestation {
            id,
            contract_id: contract_id.clone(),
            wasm_hash: wasm_hash.clone(),
            method,
            source_sha256,
            source_uri,
            rebuild_log_sha256,
            report_uri,
            attestor: attestor.clone(),
            verified_at: env.ledger().timestamp(),
            revoked: false,
            revoke_reason: String::from_str(&env, ""),
        };
        put_attestation(&env, &att);

        // Latest pointer for the contract.
        let latest_key = DataKey::Latest(contract_id.clone());
        env.storage().persistent().set(&latest_key, &id);
        env.storage()
            .persistent()
            .extend_ttl(&latest_key, TTL_THRESHOLD, TTL_EXTEND);

        // Append to contract history.
        let hist_key = DataKey::History(contract_id.clone());
        let mut hist: Vec<u64> = env
            .storage()
            .persistent()
            .get(&hist_key)
            .unwrap_or_else(|| Vec::new(&env));
        hist.push_back(id);
        env.storage().persistent().set(&hist_key, &hist);
        env.storage()
            .persistent()
            .extend_ttl(&hist_key, TTL_THRESHOLD, TTL_EXTEND);

        // Append to the bounded recent index.
        let mut recent: Vec<u64> = env
            .storage()
            .instance()
            .get(&DataKey::Recent)
            .unwrap_or_else(|| Vec::new(&env));
        recent.push_back(id);
        while recent.len() > RECENT_CAP {
            recent.remove(0);
        }
        env.storage().instance().set(&DataKey::Recent, &recent);

        // Update aggregate stats.
        let mut s = read_stats(&env);
        s.attestations += 1;
        let seen_contract_key = DataKey::ContractSeen(contract_id.clone());
        if !env
            .storage()
            .persistent()
            .get::<_, bool>(&seen_contract_key)
            .unwrap_or(false)
        {
            env.storage().persistent().set(&seen_contract_key, &true);
            env.storage()
                .persistent()
                .extend_ttl(&seen_contract_key, TTL_THRESHOLD, TTL_EXTEND);
            s.contracts += 1;
        }
        let seen_wasm_key = DataKey::WasmSeen(wasm_hash.clone());
        if !env
            .storage()
            .persistent()
            .get::<_, bool>(&seen_wasm_key)
            .unwrap_or(false)
        {
            env.storage().persistent().set(&seen_wasm_key, &true);
            env.storage()
                .persistent()
                .extend_ttl(&seen_wasm_key, TTL_THRESHOLD, TTL_EXTEND);
            s.wasms += 1;
        }
        env.storage().instance().set(&DataKey::Stats, &s);

        env.events().publish(
            (symbol_short!("attest"), contract_id),
            (id, wasm_hash, method, attestor),
        );
        bump_instance(&env);
        Ok(id)
    }

    /// Revoke an attestation. Attestor only. The record stays in history and
    /// remains `latest` (marked revoked) until a newer attestation supersedes it.
    pub fn revoke(
        env: Env,
        attestor: Address,
        id: u64,
        reason: String,
    ) -> Result<(), Error> {
        attestor.require_auth();
        if !read_attestors(&env).contains(attestor.clone()) {
            return Err(Error::NotAttestor);
        }
        if reason.len() > MAX_REASON_LEN {
            return Err(Error::InvalidUri);
        }
        let key = DataKey::Attestation(id);
        let mut att: Attestation = match env.storage().persistent().get(&key) {
            Some(a) => a,
            None => return Err(Error::NotFound),
        };
        if att.revoked {
            return Err(Error::AlreadyRevoked);
        }
        att.revoked = true;
        att.revoke_reason = reason;
        put_attestation(&env, &att);

        let mut s = read_stats(&env);
        s.revocations += 1;
        env.storage().instance().set(&DataKey::Stats, &s);

        env.events().publish(
            (symbol_short!("revoke"), att.contract_id.clone()),
            (id, attestor),
        );
        bump_instance(&env);
        Ok(())
    }

    /// The newest attestation for `contract_id`, if any.
    pub fn get_latest(env: Env, contract_id: Address) -> Option<Attestation> {
        let id: u64 = env
            .storage()
            .persistent()
            .get(&DataKey::Latest(contract_id))
            .unwrap_or(0);
        if id == 0 {
            return None;
        }
        env.storage().persistent().get(&DataKey::Attestation(id))
    }

    /// All attestations for `contract_id`, oldest first.
    pub fn get_history(env: Env, contract_id: Address) -> Vec<Attestation> {
        let hist: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::History(contract_id))
            .unwrap_or_else(|| Vec::new(&env));
        let mut out: Vec<Attestation> = Vec::new(&env);
        for id in hist.iter() {
            if let Some(a) = env.storage().persistent().get(&DataKey::Attestation(id)) {
                out.push_back(a);
            }
        }
        out
    }

    /// Fetch one attestation by id.
    pub fn get_attestation(env: Env, id: u64) -> Option<Attestation> {
        env.storage().persistent().get(&DataKey::Attestation(id))
    }

    /// Aggregate counters.
    pub fn stats(env: Env) -> Stats {
        read_stats(&env)
    }

    /// Most recent attestations, newest first, at most `limit` (capped at
    /// `RECENT_CAP`).
    pub fn list_recent(env: Env, limit: u32) -> Vec<Attestation> {
        let cap = if limit > RECENT_CAP { RECENT_CAP } else { limit };
        let recent: Vec<u64> = env
            .storage()
            .instance()
            .get(&DataKey::Recent)
            .unwrap_or_else(|| Vec::new(&env));
        let mut out: Vec<Attestation> = Vec::new(&env);
        let len = recent.len();
        let mut taken: u32 = 0;
        while taken < cap && taken < len {
            let id = recent.get_unchecked(len - 1 - taken);
            if let Some(a) = env.storage().persistent().get(&DataKey::Attestation(id)) {
                out.push_back(a);
            }
            taken += 1;
        }
        out
    }
}

mod test;
