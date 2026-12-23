#![no_std]
//! SourceProof showcase contract — a tiny counter used to demonstrate the full
//! SEP-58 reproducible-build → on-chain verification pipeline end to end.
//!
//! License: MIT

use soroban_sdk::{contract, contractimpl, Env};

const COUNT_KEY: &str = "count";

#[contract]
pub struct SampleCounter;

#[contractimpl]
impl SampleCounter {
    /// Read the current count (0 if never incremented).
    pub fn count(env: Env) -> u32 {
        env.storage().instance().get(&COUNT_KEY).unwrap_or(0)
    }

    /// Add `by` to the counter and return the new value.
    pub fn increment(env: Env, by: u32) -> u32 {
        let next = Self::count(env.clone()) + by;
        env.storage().instance().set(&COUNT_KEY, &next);
        next
    }

    /// Reset the counter to zero and return the previous value.
    pub fn reset(env: Env) -> u32 {
        let prev = Self::count(env.clone());
        env.storage().instance().set(&COUNT_KEY, &0u32);
        prev
    }

    /// Contract version string.
    pub fn version() -> u32 {
        1
    }
}

mod test;
