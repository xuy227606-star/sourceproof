# SourceProof — Architecture

```
             ┌──────────────────────────────┐
             │  Stellar testnet (Soroban)   │
             │                              │
             │  verification-registry  ◄────┼── attest / revoke (attestor auth)
             │  (Attestation records)       │
             │                              │
             │  target contract's Wasm      │◄── getLedgerEntries (RPC)
             └──────────────┬───────────────┘
                            │ RPC (JSON-RPC 2.0, no API key)
        ┌───────────────────┴────────────────────┐
        │                                        │
┌───────▼────────┐                     ┌─────────▼───────────┐
│ sourceproof CLI│                     │ web explorer        │
│ (Node ≥22, TS) │                     │ (static HTML/JS)    │
│ verify / attest│                     │ stats(), list_recent│
└───────┬────────┘                     │ get_latest/history  │
        │ clean rebuild                 └─────────┬───────────┘
┌───────▼────────┐                               │ fallback
│ temp dir       │                        web/data/snapshot.json
│ archive → tar  │                        web/data/reports/*.json
│ stellar build  │
└────────────────┘
```

## 1. `contracts/verification-registry`

An append-only, publicly readable ledger of verification attestations.

```rust
pub struct Attestation {
    pub id: u64,                       // monotonic, starts at 1
    pub contract_id: Address,          // contract whose Wasm was verified
    pub wasm_hash: BytesN<32>,         // SHA-256 of the on-chain Wasm
    pub method: u32,                   // 1=rebuild, 2=attestation(SEP-55), 3=both
    pub source_sha256: BytesN<32>,     // SEP-58: SHA-256 of the source archive
    pub source_uri: String,            // SEP-58: where that archive lives
    pub rebuild_log_sha256: BytesN<32>,// SHA-256 of the verification receipt
    pub report_uri: String,            // URI of the machine-readable receipt
    pub attestor: Address,             // who signed this attestation
    pub verified_at: u64,              // ledger timestamp (Protocol 30: ms)
    pub revoked: bool,
    pub revoke_reason: String,
}
```

Methods:

| Method | Auth | Notes |
| --- | --- | --- |
| `__constructor(admin, attestors)` | admin | dedupes attestors, sets zero stats |
| `add_attestor(admin, addr)` / `remove_attestor(admin, addr)` | admin | allow-list management |
| `attest(attestor, contract_id, wasm_hash, method, source_sha256, source_uri, rebuild_log_sha256, report_uri) -> u64` | attestor + allow-list | validates method 1..=3, URI length ≤ 256, non-zero hashes; makes it `latest`, appends history and bounded recent index; emits `("attest", contract_id)` |
| `revoke(attestor, id, reason)` | attestor + allow-list | marks `revoked`, increments `revocations`, emits `("revoke", contract_id)` |
| `get_latest(contract_id) -> Option<Attestation>` | view | newest record (even if revoked) |
| `get_history(contract_id) -> Vec<Attestation>` | view | oldest first |
| `get_attestation(id)` | view | by id |
| `stats() -> Stats` | view | `{attestations, revocations, contracts, wasms}` |
| `list_recent(limit) -> Vec<Attestation>` | view | newest first, capped at 50 |

Storage: instance (admin, attestors, next id, stats, recent ids ≤ 50),
persistent (one entry per attestation, per-contract latest pointer and
history index, dedupe markers for stats). TTLs are extended on every write
(threshold 17,280 ledgers ≈ 1 day; extend to 518,400 ledgers ≈ 30 days).

The registry deliberately does **not** verify anything itself: it records
*who attested what, when and how*. Verification is reproducible by anyone
with the CLI; the registry is the public, tamper-evident index of those claims.

## 2. `cli/` — the `sourceproof` CLI

Zero runtime dependencies; TypeScript sources run directly on Node ≥ 22.18
(`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` aside, only erasable syntax is used).

```
cli/src/xdr.ts        minimal XDR reader/writer, StrKey (base32+CRC16), ScVal codec,
                      LedgerKey builders (ContractData instance, ContractCode),
                      simulateTransaction envelope builder
cli/src/wasm-meta.ts  WebAssembly section walker → contractmetav0 → SEP-58 summary
cli/src/rpc.ts        Stellar RPC: fetchContractWasm (getLedgerEntries), simulateView,
                      typed registry readers
cli/src/verify.ts     verify pipeline + JSON receipt (schema sourceproof.receipt/v1)
cli/src/attest.ts     verify → write report → call registry.attest via stellar CLI
cli/src/snapshot.ts   build web/data/snapshot.json from live registry
cli/src/config.ts     deployments/<network>.json lookup
cli/src/index.ts      arg parsing, commands: verify | attest | check-meta | info | snapshot
```

### Verification pipeline (`verify`)

1. **wasm_fetch** — `getLedgerEntries` for the contract instance
   (`LedgerKey::ContractData`, key `SCV_LEDGER_KEY_CONTRACT_INSTANCE`,
   persistent) → `ContractExecutable::Wasm(hash)` → `getLedgerEntries` for
   `LedgerKey::ContractCode(hash)` → Wasm bytes; SHA-256 self-check.
2. **sep58_metadata** — walk the Wasm sections, decode `contractmetav0`
   (`SCMetaEntry` → `SCMetaV0 { key, val }`), group into `rsver`,
   `rssdkver`, `cliver`, `bldimg`, `bldopt[]`, `bldarg[]`, `source_sha256`,
   `source_uri`, `source_repo`; validate SEP-58 formats.
3. **source_hash** — obtain the archive (`--source path|url` or
   `source_uri`), SHA-256 it, compare with `source_sha256`. Mismatch = FAIL
   (this is the tampered-source detection).
4. **toolchain_environment** — compare local `stellar --version` /
   `rustc --version` with `cliver` / `rsver`.
5. **rebuild** — extract archive to a fresh `mkdtemp` dir (must contain one
   top-level directory per SEP-58), replay `bldarg` (default `contract build`)
   + `bldopt` flags + every recorded meta entry as `--meta k=v` so the rebuilt
   `contractmetav0` is byte-identical. Uses Docker + recorded `bldimg` when
   Docker is available or `--image` is given; otherwise the local toolchain.
6. **byte_compare** — byte-for-byte comparison and SHA-256 of rebuilt vs
   on-chain Wasm; reports first differing offset.
7. **build_attestation** (optional, SEP-55) — `gh attestation verify <wasm>
   --repo owner/repo`; if `gh` is absent, falls back to the GitHub REST
   attestations endpoint and explicitly reports "NOT verified".

Exit codes: `0` verified / verified_source_only, `1` failed, `2` metadata
missing, `3` usage.

### Receipt (`sourceproof.receipt/v1`)

Deterministic JSON: contract, network, on-chain/rebuilt hashes + sizes,
`byte_identical`, `first_diff_offset`, metadata summary + warnings, source
hash info, rebuild block (method, command, exit code, duration, toolchain
environment, stdout/stderr tails), build attestation status, `checks[]`, and
`receipt_sha256` = SHA-256 of the JSON without that field. On-chain
`rebuild_log_sha256` is the SHA-256 of the written receipt file.

## 3. `web/` — explorer

Static site, no build step, no analytics, no cookies, no third-party
requests. `web/rpc.js` re-implements the same minimal XDR in the browser:
`simulateTransaction` for `stats()`, `list_recent()`, `get_latest()`,
`get_history()`, and `getLedgerEntries` for Wasm + `contractmetav0` parsing.
If the RPC is unreachable it falls back to `web/data/snapshot.json`
(generated by `sourceproof snapshot`). Contract pages show the hash
comparison, SEP-58 table, checklist, rebuild proof log, history timeline and
a copyable `npx sourceproof verify …` command.

## 4. Cross-machine reproducibility

- Toolchain pinned by `Cargo.lock` + recorded `rsver`/`cliver`/`rssdkver`;
  build flags in `bldopt` (`--package=… --locked`); build image pinned by
  digest in `bldimg` (`docker.io/stellar/stellar-cli:30.1.0@sha256:e52b73…`).
- The repo has no `rust-toolchain.toml` (so rustup cannot drift mid-build);
  `RUSTUP_TOOLCHAIN` is passed into container builds from the image's default.
- `--locked` prevents dependency re-resolution; `Cargo.lock` is committed and
  archived.
- Wasm builds are deterministic across clean directories: verified
  byte-for-byte by `sourceproof verify` for both deployed contracts.

## 5. Trust boundary

- The registry is only as honest as its attestors: read `attestor` and the
  explorer's trust note. Anyone can run `sourceproof verify` locally.
- The web explorer does not rebuild; it renders on-chain data + bundled
  receipts. Rebuild happens in the CLI on the verifier's machine.
- SEP-58 proves "this source + this toolchain → these bytes"; it says nothing
  about whether the source is safe or correct.
