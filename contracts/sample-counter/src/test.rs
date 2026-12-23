#![cfg(test)]

use super::*;
use soroban_sdk::Env;

#[test]
fn starts_at_zero() {
    let env = Env::default();
    let id = env.register(SampleCounter, ());
    let client = SampleCounterClient::new(&env, &id);
    assert_eq!(client.count(), 0);
    assert_eq!(client.version(), 1);
}

#[test]
fn increments_and_resets() {
    let env = Env::default();
    let id = env.register(SampleCounter, ());
    let client = SampleCounterClient::new(&env, &id);
    assert_eq!(client.increment(&5), 5);
    assert_eq!(client.increment(&7), 12);
    assert_eq!(client.count(), 12);
    assert_eq!(client.reset(), 12);
    assert_eq!(client.count(), 0);
}
