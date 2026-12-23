# SourceProof — developer shortcuts
#
# Prerequisites: Rust 1.100.1 + wasm32v1-none target, Stellar CLI 30.1.0,
# Node.js ≥ 22.18. See README.md.

SHELL := /bin/bash
CARGO_JOBS ?= 1
NETWORK ?= testnet

.PHONY: build test test-contracts test-cli build-release deploy attest snapshot web-serve clean

## Build the contract Wasm (no SEP-58 metadata; fast dev loop)
build:
	CARGO_BUILD_JOBS=$(CARGO_JOBS) stellar contract build

## Run the contract unit tests (reduce CARGO_JOBS on small machines)
test-contracts:
	CARGO_BUILD_JOBS=$(CARGO_JOBS) cargo test --workspace

## Run the CLI unit tests
test-cli:
	cd cli && node --test test/*.test.mjs

test: test-contracts test-cli

## Build the reproducible source archive + metadata-embedded Wasm (clean checkout only)
build-release:
	./scripts/build-release.sh

## Deploy both contracts to Stellar testnet and write deployments/$(NETWORK).json
deploy:
	./scripts/deploy-testnet.sh

## Rebuild + attest both contracts on-chain with the CLI
attest:
	./scripts/attest-testnet.sh

## Refresh web/data/snapshot.json from the live registry contract
snapshot:
	cd cli && node bin/sourceproof.mjs snapshot --network $(NETWORK) --out ../web/data/snapshot.json --reports-dir ../web/data/reports

## Serve the static web explorer locally
web-serve:
	cd web && python3 -m http.server 8787

clean:
	rm -rf target contracts/*/target
