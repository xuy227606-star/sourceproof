# SourceProof

**Don't trust the badge. Rebuild it yourself.**

SourceProof verifies that a Soroban contract's on-chain Wasm was built **byte-for-byte** from the source it claims — and records that verdict in a public, on-chain **verification registry** on Stellar.

It is an end-to-end implementation of the reproducible-build half of the Stellar toolchain that is still missing today:

- reads **SEP-58** build metadata (`source_sha256`, `source_uri`, `bldimg`, `bldopt`, `rsver`, `cliver`) embedded in `contractmetav0` (SEP-46);
- fetches the source archive and verifies its SHA-256 against `source_sha256`;
- **rebuilds the contract in a clean temporary directory** with the recorded flags and toolchain;
- compares the rebuilt Wasm with the on-chain Wasm **byte-for-byte**;
- optionally verifies a **SEP-55** GitHub build attestation signature with `gh attestation verify` (the check that `stellar contract info build` and Stellar Lab currently skip);
- submits the receipt to a **Soroban registry contract** and shows everything in a zero-tracking web explorer.

> Built for **Stellar Hacks: Full Orbit** (DoraHacks). Testnet only — no mainnet funds involved.

---

## Live testnet evidence

| What | Where |
| --- | --- |
| Verification registry contract | see [`deployments/testnet.json`](deployments/testnet.json) → `registry_id` |
| Sample counter contract (showcase) | see [`deployments/testnet.json`](deployments/testnet.json) → `contracts["sample-counter"].contract_id` |
| On-chain attestation receipts | [`reports/`](reports) (one JSON per contract, hash recorded on-chain) |
| Source archive committed to by `source_sha256` | [`releases/sourceproof-v0.1.0-source.tar.gz`](releases/sourceproof-v0.1.0-source.tar.gz) |
| Built Wasm with SEP-58 metadata | [`releases/verification-registry.wasm`](releases/verification-registry.wasm), [`releases/sample-counter.wasm`](releases/sample-counter.wasm) |
| Web explorer (static) | [`web/`](web) — open locally with `python3 -m http.server` or deploy to any static host |

Deployment tx hashes, attestation tx hashes and contract IDs are recorded in [`deployments/testnet.json`](deployments/testnet.json) and [`docs/evidence.md`](docs/evidence.md).

### Try it in one command

```sh
# from the repo root, Node >= 22.18, Stellar CLI 30.1.0 + rustc 1.100.1 on PATH
node cli/bin/sourceproof.mjs verify <CONTRACT_ID> --network testnet \
  --source releases/sourceproof-v0.1.0-source.tar.gz
```

That fetches the Wasm from Stellar testnet RPC, checks the source archive hash, rebuilds in a fresh temp dir and prints a ✅/❌ checklist plus a JSON receipt (`--json`). Exit code `0` = verified, `1` = failed, `2` = metadata missing.

---

## What is in the box

```
contracts/verification-registry/  Soroban registry: attest / revoke / get_latest / get_history / stats / list_recent
contracts/sample-counter/         tiny showcase contract built through the full SEP-58 pipeline
cli/                              `sourceproof` CLI (TypeScript, zero deps, Node >= 22.18 runs it directly)
web/                              static explorer (no build step, no cookies, no third-party requests)
reports/                          verification receipts (schema sourceproof.receipt/v1)
deployments/                      testnet deployment + attestation records
releases/                         SEP-58 source archive + metadata-embedded Wasm
scripts/                          build-release.sh · deploy-testnet.sh · attest-testnet.sh
docs/                             evidence log + screenshots
```

### 1. `verification-registry` (Soroban)

Public, append-only ledger of verification attestations:

```rust
pub struct Attestation {
    pub id: u64,
    pub contract_id: Address,
    pub wasm_hash: BytesN<32>,          // SHA-256 of the verified on-chain Wasm
    pub method: u32,                    // 1 = rebuild, 2 = SEP-55 attestation, 3 = both
    pub source_sha256: BytesN<32>,      // SEP-58 source archive hash
    pub source_uri: String,
    pub rebuild_log_sha256: BytesN<32>, // SHA-256 of the JSON receipt
    pub report_uri: String,
    pub attestor: Address,
    pub verified_at: u64,               // Protocol 30 ledger timestamp (ms)
    pub revoked: bool,
    pub revoke_reason: String,
}
```

- `attest(attestor, …)` — requires `attestor.require_auth()` and allow-list membership; validates method/URI/hash inputs; newest record becomes `latest`, history is append-only; emits `("attest", contract_id)`.
- `revoke(attestor, id, reason)` — marks a record revoked; kept in history.
- Admin manages the attestor allow-list (`add_attestor` / `remove_attestor`).
- Views: `get_latest`, `get_history`, `get_attestation`, `stats`, `list_recent` (capped at 50).
- **17 unit tests** cover auth, allow-list, validation, latest/history, revoke, stats, recency cap, events, duplicate attestors.

### 2. `sourceproof` CLI

```sh
node cli/bin/sourceproof.mjs verify <contract-id> [--network testnet] [--source <archive|url>]
                                    [--no-rebuild] [--image <docker-image>] [--json] [--out receipt.json]
                                    [--work-dir <dir>] [--keep-temp] [--skip-github]
node cli/bin/sourceproof.mjs check-meta <wasm-file> [--json]
node cli/bin/sourceproof.mjs attest <contract-id> --registry <C...> --source-account <key> [--method rebuild]
node cli/bin/sourceproof.mjs info [--network testnet] [--registry <C...>]
node cli/bin/sourceproof.mjs snapshot --out web/data/snapshot.json
```

- Its own XDR + StrKey + ScVal codec, Wasm section walker and `contractmetav0` parser — **no stellar-sdk, no npm dependencies**.
- Rebuild invokes `stellar <bldarg|contract build> <bldopt...> --meta …` with every recorded meta entry replayed so the rebuilt `contractmetav0` is byte-identical. When Docker and a recorded `bldimg` are available it rebuilds inside the digest-pinned image (`docker run -v $PWD:/source <bldimg>`); otherwise it uses the local toolchain and checks `rustc`/`stellar` versions against `rsver`/`cliver`.
- SEP-55: `gh attestation verify <wasm> --repo owner/repo`. If `gh` is missing it falls back to the GitHub REST attestation endpoint and reports **"NOT verified"** rather than pretending.
- **13 unit tests** (`cd cli && node --test test/*.test.mjs`) + end-to-end script (`node test/e2e.mjs`): positive rebuild on both deployed contracts, tampered-source negative test, metadata-missing negative test.
- The rebuild tree needs ~1.5 GB of disk (Rust target dir). If your `/tmp` is a small tmpfs, point the CLI at a larger directory with `--work-dir <dir>` or `SOURCEPROOF_WORK_DIR=<dir>`.

### 3. Web explorer

Static HTML/CSS/ES modules. Reads the registry contract **directly from Stellar RPC** in your browser (`simulateTransaction` for `stats()` / `list_recent()` / `get_latest()` / `get_history()`, `getLedgerEntries` for Wasm + metadata), with a bundled snapshot fallback (`web/data/snapshot.json`).

- Home: live stats, latest attestations, how it works, honest trust boundary.
- `#/c/<contract-id>`: verification status, **byte-for-byte SHA-256 comparison**, checklist, SEP-58 metadata table, rebuild proof log, attestation history timeline, copyable CLI command, links to Stellar Expert.

```sh
cd web && python3 -m http.server 8787   # → http://localhost:8787
```

---

## Reproduce from a clean clone

Prerequisites: Rust **1.100.1** (`rustup target add wasm32v1-none`), Stellar CLI **30.1.0**, Node.js **≥ 22.18** (`node --version`), Python 3 (optional, to serve `web/`). No environment variables or secrets are required for verification.

```sh
# contract unit tests — 17 registry tests + 2 counter tests
cargo test --workspace

# CLI unit tests — 13 tests, offline
cd cli && node --test test/*.test.mjs && cd ..

# verify the deployed registry contract end-to-end (fetches Wasm, verifies archive sha256,
# rebuilds in a clean temp dir, compares bytes) — the archived source is committed in releases/
REGISTRY=$(node -e "console.log(require('./deployments/testnet.json').registry_id)")
node cli/bin/sourceproof.mjs verify "$REGISTRY" --network testnet \
  --source releases/sourceproof-v0.1.0-source.tar.gz --work-dir ./tmp-rebuild --json
```

(`--work-dir` is only needed when the default temp directory is a small tmpfs; on a normal machine omit it. You can also omit `--source`: the CLI then downloads the SEP-58 `source_uri` — the same archive, from this repository.)

### Rebuilding the full pipeline yourself (testnet only)

```sh
# 1. archive the source tree (must be a clean checkout without releases/ artifacts) and
#    build both contracts with SEP-58 metadata embedded
./scripts/build-release.sh

# 2. generate/use the throwaway testnet key `sourceproof-deployer` (via friendbot) and deploy
./scripts/deploy-testnet.sh

# 3. verify + attest both contracts on-chain
./scripts/attest-testnet.sh

# 4. refresh the web snapshot
node cli/bin/sourceproof.mjs snapshot --out web/data/snapshot.json --reports-dir web/data/reports
```

`scripts/build-release.sh` embeds:

| SEP-58 field | Value |
| --- | --- |
| `bldimg` | `docker.io/stellar/stellar-cli:30.1.0@sha256:e52b73bd1ddd4509663ce0ce9f962801361076af62e6a474dab2f271f49c6ca5` (digest-pinned single-arch amd64 manifest; image ships `RUST_VERSION=1.100.1`) |
| `bldopt` | `--package=<pkg>` and `--locked` |
| `source_uri` | `https://raw.githubusercontent.com/xuy227606-star/sourceproof/main/releases/sourceproof-v0.1.0-source.tar.gz` |
| `source_sha256` | SHA-256 of `releases/sourceproof-v0.1.0-source.tar.gz` |
| `source_repo` | `github:xuy227606-star/sourceproof` (pre-v0.4 identifier, used to locate SEP-55 attestations) |

---

## What is live vs. simulated — honest statement

**Live on Stellar testnet (real transactions):**
- `verification-registry` and `sample-counter` are deployed; the registry has on-chain attestation records written by `sourceproof attest`; contract IDs and tx hashes are in `deployments/testnet.json` and `docs/evidence.md`.
- `sourceproof verify` performs a real RPC fetch, real SHA-256 checks and a real clean-directory rebuild (`stellar contract build`) of both contracts, reproducing the on-chain Wasm byte-for-byte. Receipts are in `reports/`.

**Deliberately not done / limitations:**
- **Web explorer does not rebuild contracts in the browser.** It shows on-chain data and bundled receipts; the independent rebuild is the CLI's job, so users need not trust our server. That is the SEP-58 spirit.
- **Docker was not available in the build sandbox.** The demo builds and rebuilds ran locally with Rust 1.100.1 + Stellar CLI 30.1.0 — the exact toolchain versions bundled in the recorded `bldimg` image (`RUST_VERSION=1.100.1`) — and reproduced identical bytes. The CLI supports container rebuilds (`bldimg` + Docker, or `--image <img>`), but the container path itself was not executed in the sandbox.
- **No SEP-55 GitHub attestation is published yet**, because the repository was created at the end of the build window. The CLI's `build_attestation` check therefore reports `not_found`/`unavailable`; `gh attestation verify` is implemented and reported honestly, never assumed. See `reports/*.json` → `build_attestation`.
- **Single attestor** (the deployer key `sourceproof-deployer`) is allow-listed in the deployed registry. The contract supports admin-managed allow-lists and revocation, covered by tests.
- Testnet only. No mainnet deployment, no audit, no token, no funds.

---

## Why this matters (market fit)

- **Stellar Registry** (launched Nov 2026) shows SEP-58 fields but does not rebuild.
- `stellar contract info build` and Stellar Lab's "Verified Build" show metadata but **do not verify SEP-55 attestation signatures**.
- Stellar Expert's verification pipeline is paused; rebuilding the same source on another machine routinely produces different hashes without a pinned environment.
- Soroban secures billions in tokenized assets (RWA, stablecoins): wallets, DeFi pools, issuers and auditors need a fast way to answer *"is this exact bytecode what the source says?"* — and to publish the answer for everyone.

**Users:** wallet/explorer due-diligence teams, RWA/stablecoin issuers, auditors, contract developers who want a "rebuild verified" badge and API (`stats()` / `list_recent()` / `get_latest()`).

---

## Scoring map

| Criterion | Where to look |
| --- | --- |
| Working product (30) | `cargo test --workspace` (19 tests), `node --test` (13 tests), live testnet contracts + attestations, `sourceproof verify` receipt, screenshots in `docs/screenshots/` |
| Innovation (25) | First rebuild-based source verification + on-chain verification registry for Soroban; independent implementation of SEP-58/SEP-55/SEP-46 parsing; fills gaps explicitly left by official tooling |
| Market fit (25) | RWA/wallet/auditor due diligence, `stats()`/views for any frontend, badge + receipt URI per contract |
| Code quality (20) | Rust workspace with 19 tests, zero-dependency TS CLI with 13 tests + e2e, docs (README/AGENTS/ARCHITECTURE), MIT license, pinned lockfile, scripted build/deploy/attest pipeline |

## License

MIT — see [LICENSE](LICENSE).
