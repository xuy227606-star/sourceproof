# SourceProof — on-chain evidence (Stellar testnet)

Generated 2026-12-23 (UTC). Network: **Stellar testnet** (`Test SDF Network ; September 2015`, Protocol 30).
Deployer / admin / attestor account: `GC44HOYTRMJRAMK2I4IA7NIN3ZFECEUX4NNMKMRKEGVBWOP6PO3FB3GR` (throwaway testnet key `sourceproof-deployer`, funded by friendbot; private key never committed).

## Contracts

| | Verification Registry | Sample Counter (showcase) |
| --- | --- | --- |
| Contract ID | `CCX5L44GRWJBFUUQ4UDGSVY7ETF3AIZZCTV7IEUAWHOP52TAP5P3XQ7H` | `CCDCZFAMPOLZYIR3EIQRCLDBPNBQC2223VDWUZJN2ED3SY5MYWNRLNQF` |
| Wasm SHA-256 | `98723b87bd32887a75500887e4614c8386cdae1d779962b5985b96a9c6b44634` | `f50d4c3f2dfb9c197ac8cbb37630693ce68908bdd39f0439782f090e5a2ca816` |
| Wasm size | 12,194 bytes | 1,415 bytes |
| Deploy tx | `c9b786faa0f63ad1d23da3863ab633f24e0b924d64293abcfa614ea2f1665eb5` | `9c4cfbd86ce93ea1f1d4f7615084cefbd94d434758609eddf58a7ee7000c6a09` |
| On-chain attestation | id **#1** (self-attestation) | id **#2** |
| Attest tx | `c7e7c7a15623741ed9283c8a20b686e8f9f19a51744f4c281f332501bcae34cc` | `af8e1425d34ca0c7cf844a57cd5d26e9e578871c0e4bb7c37905e5382d20ac64` |
| Receipt file | `reports/CCX5L44GRWJBFUUQ4UDGSVY7ETF3AIZZCTV7IEUAWHOP52TAP5P3XQ7H.json` | `reports/CCDCZFAMPOLZYIR3EIQRCLDBPNBQC2223VDWUZJN2ED3SY5MYWNRLNQF.json` |
| Receipt SHA-256 (`rebuild_log_sha256` on-chain) | `453d81d98dd445185df5392238ad56f426e9ad150c68c664e21d2befcdf2287b` | `4ae7f69e7c97cd454084f89aceb41041bee71f295e4bdf8c5b7ecbba81638fcc` |
| Explorer | https://stellar.expert/explorer/testnet/contract/CCX5L44GRWJBFUUQ4UDGSVY7ETF3AIZZCTV7IEUAWHOP52TAP5P3XQ7H | https://stellar.expert/explorer/testnet/contract/CCDCZFAMPOLZYIR3EIQRCLDBPNBQC2223VDWUZJN2ED3SY5MYWNRLNQF |
| Lab | https://lab.stellar.org/r/testnet/contract/CCX5L44GRWJBFUUQ4UDGSVY7ETF3AIZZCTV7IEUAWHOP52TAP5P3XQ7H | https://lab.stellar.org/r/testnet/contract/CCDCZFAMPOLZYIR3EIQRCLDBPNBQC2223VDWUZJN2ED3SY5MYWNRLNQF |

Tx pages: https://stellar.expert/explorer/testnet/tx/&lt;hash&gt; (use the hashes above).

## Source archive (SEP-58 `source_sha256`)

| Field | Value |
| --- | --- |
| Archive | `releases/sourceproof-v0.1.0-source.tar.gz` (79,367 bytes, single top-level dir `source/`) |
| `source_sha256` | `cf399f98aa7165d7e8f5ea3a71d901d3a62c9a824b33de6363c7be6d13ad2e4a` |
| `source_uri` | https://raw.githubusercontent.com/xuy227606-star/sourceproof/main/releases/sourceproof-v0.1.0-source.tar.gz |
| `source_repo` | `github:xuy227606-star/sourceproof` |
| `bldimg` | `docker.io/stellar/stellar-cli:30.1.0@sha256:e52b73bd1ddd4509663ce0ce9f962801361076af62e6a474dab2f271f49c6ca5` |
| `bldopt` | `--package=<crate>` `--locked` |
| `rsver` / `rssdkver` / `cliver` | `1.100.1` / `30.1.0#1a4c2e0f…` / `30.1.0#91ab0ef3…` |
| Repo commit the archive was taken from | `a7e4205` (contracts, Cargo.lock, CLI, web explorer) |

The raw URL returns the archive bytes whose SHA-256 is `cf399f98…` (checked at build time).

## Reconstruction steps (all verified in this build)

1. `bash scripts/build-release.sh` → archive `cf399f98…`; `verification-registry.wasm` `98723b87…`; `sample-counter.wasm` `f50d4c3f…`.
2. `bash scripts/deploy-testnet.sh` → deploy txs above; constructor args: `admin = attestor = GC44HOY…3GR`.
3. `node cli/bin/sourceproof.mjs attest <id> --network testnet --registry CCX5L44…3Q7H --source releases/sourceproof-v0.1.0-source.tar.gz --source-account sourceproof-deployer --method rebuild --report reports/<id>.json`
   - verify: `wasm_fetch pass · sep58_metadata pass · source_hash pass · toolchain_environment pass · rebuild pass (local toolchain, ~164–171 s) · byte_compare pass`
   - attest: registry `attest(...)` transaction above; `rebuild_log_sha256` = SHA-256 of the written receipt file (matches table above).
4. `node cli/bin/sourceproof.mjs snapshot --out web/data/snapshot.json` → web snapshot with 2 attestations / 2 contracts.

## What was checked on-chain after attestation

- `stats()` → `{ attestations: 2, contracts: 2, wasms: 2, revocations: 0 }`
- `list_recent(10)` → #2 sample-counter (`f50d4c3f…`), #1 verification-registry (`98723b87…`), both `method = 1 (Rebuild)`, `revoked = false`.
- `get_latest` / `get_history` return the records shown in the explorer.

## Known honest caveats (see README "What is live vs. simulated")

- The receipts in `reports/` were generated before the repository had finished propagating publicly, so their `build_attestation` field reads `unavailable — repository … HTTP 404`. There is still no SEP-55 GitHub build attestation; later runs correctly report `not_found` (repository is public, no attestation published).
- Docker was not available in the build sandbox: rebuilds ran on the pinned local toolchain (`rustc 1.100.1`, `stellar 30.1.0`) which matches the recorded `rsver`/`cliver` and the `bldimg` image's bundled `RUST_VERSION=1.100.1`. The container path is implemented (`bldimg` + Docker) but was not executed here.
- The archive snapshot was taken at commit `a7e4205`. Later commits add this evidence file, deployment records, receipts, screenshots and a mobile CSS fix; no contract source or build input changed after the archive.

## Superseded test deployments (not referenced anywhere)

While iterating, earlier testnet deployments of the same Wasm lineage were made with the same deployer key (`CALFZSRJ…DW3Z`, `CB7MWWV…AIF`, `CDWBPB3…DN`). Only the contracts in the table above are referenced by the repo, receipts, explorer snapshot and README.

## Independent re-verify (after publication)

Running `node cli/bin/sourceproof.mjs verify <sample-counter> --network testnet --json` with **no `--source` flag** downloads the archive from the SEP-58 `source_uri` on GitHub, verifies `source_sha256`, rebuilds in a clean directory and compares bytes:

- status `verified`, `byte_identical: true`, rebuilt == on-chain `f50d4c3f…`, rebuild 178.6 s, `build_attestation: not_found` (repo is public; no SEP-55 attestation is published).
- receipt saved as `docs/reverify-sample.json` (`receipt_sha256` inside).

Negative tests (same CLI):

| Case | Result |
| --- | --- |
| Tampered source archive (1 bit flipped) on registry `CCX5L44…` | exit **1**, `status: failed`, `source_hash`: `TAMPERED/MISMATCH: archive sha256 d105a9f4… ≠ metadata source_sha256 cf399f98…` |
| Contract without SEP-58 metadata (`CBEBVBW5YHMNYJIK65WEK4AWVL4N3JS77CL5AB47ZJKHNBZFUILICENY`, testnet hello-world) | exit **2**, `status: metadata_missing` |
