# AGENTS.md — how to run SourceProof

Short, factual operating instructions for a new developer (or coding agent).

## What is in this repo

| Path | What |
| --- | --- |
| `contracts/verification-registry/` | Soroban contract: on-chain registry of source-verification attestations (`attest`, `revoke`, `get_latest`, `get_history`, `stats`, `list_recent`). |
| `contracts/sample-counter/` | Tiny showcase contract built through the full SEP-58 pipeline. |
| `cli/` | `sourceproof` CLI (TypeScript, runs directly on Node ≥ 22.18, zero dependencies). |
| `web/` | Static explorer UI (plain HTML/CSS/ES modules, reads Stellar RPC from the browser). |
| `reports/` | Machine-readable verification receipts produced by the CLI. |
| `deployments/` | Testnet deployment records (contract IDs, wasm hashes, tx hashes). |
| `releases/` | SEP-58 source archive (`sourceproof-v0.1.0-source.tar.gz`) + built Wasm files. |
| `scripts/` | `build-release.sh`, `deploy-testnet.sh`, `attest-testnet.sh`. |

## Toolchain

- Rust **1.100.1** with target `wasm32v1-none`
- Stellar CLI **30.1.0**
- Node.js **≥ 22.18** (TypeScript type-stripping; no build step, no npm install)

## Commands (from a clean clone)

```sh
# 1. Contract unit tests (17 + 2 tests)
cargo test --workspace

# 2. CLI unit tests (13 tests, no network)
cd cli && node --test test/*.test.mjs && cd ..

# 3. Verify a deployed contract (live RPC → clean rebuild → byte compare)
#    (add --work-dir ./tmp-rebuild if your OS tmpdir is small; needs ~1.5 GB)
node cli/bin/sourceproof.mjs verify <CONTRACT_ID> --network testnet \
  --source releases/sourceproof-v0.1.0-source.tar.gz

# 4. Read SEP-58 metadata from a local Wasm
node cli/bin/sourceproof.mjs check-meta releases/verification-registry.wasm

# 5. Serve the static explorer locally
cd web && python3 -m http.server 8787
```

Deployment is only needed if you want to reproduce the whole pipeline yourself
(testnet only, needs a funded throwaway testnet key):

```sh
./scripts/build-release.sh      # clean checkout only: archive + metadata build
./scripts/deploy-testnet.sh     # generates/uses key `sourceproof-deployer`, writes deployments/testnet.json
./scripts/attest-testnet.sh     # verifies + attests both contracts on-chain
```

## Architecture in one paragraph

`verification-registry` stores append-only `Attestation` records keyed by
contract id, with an allow-list of attestors managed by an admin. The CLI
`sourceproof` implements SEP-58 verification from scratch: it fetches a
contract's Wasm from Stellar RPC, parses the `contractmetav0` custom section,
checks the SHA-256 of the source archive, rebuilds the contract in a fresh
temporary directory with the recorded toolchain/flags (`bldopt`, `bldimg`,
`rsver`/`cliver`), compares the rebuilt Wasm byte-for-byte with the on-chain
Wasm, optionally verifies a SEP-55 GitHub build attestation signature with
`gh attestation verify`, and (with `attest`) submits the receipt hash to the
registry. The web explorer reads the registry directly from RPC (via
`simulateTransaction`) and falls back to a bundled snapshot.

## Conventions

- Contract code: `#![no_std]`, `soroban-sdk = "30"`, one crate per directory under `contracts/`.
- Never commit private keys. The CLI signs only through the `stellar` CLI keystore.
- Verification receipts are deterministic JSON (schema `sourceproof.receipt/v1`); `receipt_sha256` covers the whole receipt except itself.
- Sources of truth: `deployments/testnet.json` for addresses, `reports/<contract-id>.json` for receipts, `releases/sourceproof-v0.1.0-source.tar.gz` for the archived source that `source_sha256` commits to.
