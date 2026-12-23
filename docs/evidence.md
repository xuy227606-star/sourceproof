# SourceProof — on-chain evidence (Stellar testnet)

Generated 2026-12-23 (UTC), refreshed 2026-12-23 16:23 UTC after the public-repo / clean-receipt re-attestation. Network: **Stellar testnet** (`Test SDF Network ; September 2015`, Protocol 30).
Deployer / admin / attestor account: `GC44HOYTRMJRAMK2I4IA7NIN3ZFECEUX4NNMKMRKEGVBWOP6PO3FB3GR` (throwaway testnet key `sourceproof-deployer`, funded by friendbot; private key never committed).

## Contracts

| | Verification Registry | Sample Counter (showcase) |
| --- | --- | --- |
| Contract ID | `CCX5L44GRWJBFUUQ4UDGSVY7ETF3AIZZCTV7IEUAWHOP52TAP5P3XQ7H` | `CCDCZFAMPOLZYIR3EIQRCLDBPNBQC2223VDWUZJN2ED3SY5MYWNRLNQF` |
| Wasm SHA-256 | `98723b87bd32887a75500887e4614c8386cdae1d779962b5985b96a9c6b44634` | `f50d4c3f2dfb9c197ac8cbb37630693ce68908bdd39f0439782f090e5a2ca816` |
| Wasm size | 12,194 bytes | 1,415 bytes |
| Deploy tx | `c9b786faa0f63ad1d23da3863ab633f24e0b924d64293abcfa614ea2f1665eb5` | `9c4cfbd86ce93ea1f1d4f7615084cefbd94d434758609eddf58a7ee7000c6a09` |
| **Latest attestation** | **#5** (self-attestation) · tx `c514ffe6d32e726e7edcb52219ccbac65eb56090b7039c80c5773a0422491f1d` | **#6** · tx `c06b226a3003320f15943adfb3c86f28d95b5c87857c7ca344d584d0d3999320` |
| Latest receipt file | `reports/CCX5L44GRWJBFUUQ4UDGSVY7ETF3AIZZCTV7IEUAWHOP52TAP5P3XQ7H.json` | `reports/CCDCZFAMPOLZYIR3EIQRCLDBPNBQC2223VDWUZJN2ED3SY5MYWNRLNQF.json` |
| Receipt file SHA-256 (`rebuild_log_sha256` on-chain, #5/#6) | `aa1d6773071b5d39f5b085fc97bfa506df0e22a6b39f4ffaebd723a4a2ad5983` | `029baf5ac9e7038c83d91ee0849bb9994b84c70bd40e7e69d311e83d84a12b21` |
| Receipt self-hash (`receipt_sha256` inside JSON) | `4756514952dbdde85ab46ff145eda0e0f86c205a1b037ab412c2919dfd06875e` | `02b5c812babc651c8e055fa22d0254011efe06acd43b527d509b8edda94ca340` |
| Earlier attestations (append-only history) | #1 `c7e7c7a15623741ed9283c8a20b686e8f9f19a51744f4c281f332501bcae34cc` · #3 `09d782d543df72d348d18309d94905a75100664c3c46aa10609134caf00cdb33` | #2 `af8e1425d34ca0c7cf844a57cd5d26e9e578871c0e4bb7c37905e5382d20ac64` · #4 `d014c9c5876558760c95b97cbd369d3bd75f62361e3e7a26ef154766a100aafe` |
| Archived receipts (exact bytes those attestations referenced) | `reports/archive/CCX5L44….attestation-{1,3}.json` (SHA-256 `453d81d9…`, `85677c52…`) | `reports/archive/CCDCZFAM….attestation-{2,4}.json` (SHA-256 `4ae7f69e…`, `de007858…`) |
| Explorer | https://stellar.expert/explorer/testnet/contract/CCX5L44GRWJBFUUQ4UDGSVY7ETF3AIZZCTV7IEUAWHOP52TAP5P3XQ7H | https://stellar.expert/explorer/testnet/contract/CCDCZFAMPOLZYIR3EIQRCLDBPNBQC2223VDWUZJN2ED3SY5MYWNRLNQF |
| Lab | https://lab.stellar.org/r/testnet/contract/CCX5L44GRWJBFUUQ4UDGSVY7ETF3AIZZCTV7IEUAWHOP52TAP5P3XQ7H | https://lab.stellar.org/r/testnet/contract/CCDCZFAMPOLZYIR3EIQRCLDBPNBQC2223VDWUZJN2ED3SY5MYWNRLNQF |

Tx pages: https://stellar.expert/explorer/testnet/tx/&lt;hash&gt; (use the hashes above).

### Why there are three attestations per contract (transparent history)

The registry is append-only, so the receipt refresh is visible in `get_history`:

| Attestation | Registry receipt (`rebuild_log_sha256`) | Sample receipt | What changed |
| --- | --- | --- | --- |
| #1 / #2 (15:26 UTC) | `453d81d9…` → `reports/archive/…attestation-1.json` | `4ae7f69e…` → `…attestation-2.json` | First self-attestations. Generated while the GitHub repo had not finished propagating publicly, so `build_attestation` read `unavailable — not publicly reachable (HTTP 404)` (a ⚠️ warning). |
| #3 / #4 (16:0x UTC) | `85677c52…` → `reports/archive/…attestation-3.json` | `de007858…` → `…attestation-4.json` | Re-verified after the repo became public: live GitHub check now returns `not_found` (no SEP-55 attestation published), but the `not_found` detail still contained the footnote "attestations endpoint returned HTTP 404". |
| **#5 / #6** (16:12–16:15 UTC) | **`aa1d6773…` → current `reports/…json`** | **`029baf5a…` → current `reports/…json`** | Final clean receipts: CLI wording no longer mentions any HTTP status code; `build_attestation.status = not_found`, checklist item is ℹ️ info (not a warning). Both receipts rebuilt from the SEP-58 `source_uri` (GitHub raw download), byte-identical. |

All archived receipts are kept byte-for-byte under `reports/archive/` so every attestation's `rebuild_log_sha256` can be checked against the exact file it referenced. Only #5 / #6 are current (`get_latest`).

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

The raw URL returns the archive bytes whose SHA-256 is `cf399f98…` (checked 2026-12-23 16:04 UTC and again by the #5/#6 rebuilds, which downloaded the archive from that URL with no `--source` flag).

## External testnet contracts tested (real-world contrast — NOT attested)

Two well-known contracts already deployed on Stellar testnet, listed in the Stellar Registry (`https://testnet.rgstry.xyz/api/v1/contracts`, fetched 2026-12-23), were run through `node cli/bin/sourceproof.mjs verify <id> --network testnet` exactly as they are. No result was modified. Neither carries a complete SEP-58 `source_sha256`, so the CLI stops at step 2 and exits **2** (`metadata_missing`); nothing is attested on-chain for them.

| | Blend · testnet-v2-pool | Soroswap · router |
| --- | --- | --- |
| Contract ID | `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |
| Stellar Registry | channel `blend`, contract_name `testnet-v2-pool` | channel `soroswap`, contract_name `router` |
| On-chain Wasm SHA-256 | `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e` (57,328 bytes) | `4b95bbf9caec2c6e00c786f53c5f392c2fcdb8435ac0a862ab5e0645eb65824c` (34,199 bytes) |
| `contractmetav0` entries found | `rsver 1.81.0`, `rssdkver 22.0.7#211569aa…`, `source_repo github:blend-capital/blend-contracts-v2` | `rsver 1.83.0`, `rssdkver 20.2.0#6e198b79…` |
| `sourceproof verify` result | **exit 2** · `status: metadata_missing` · `sep58_metadata: fail — metadata present (rsver, rssdkver, source_repo) but SEP-58 source_sha256 is missing` | **exit 2** · `status: metadata_missing` · `sep58_metadata: fail — metadata present (rsver, rssdkver) but SEP-58 source_sha256 is missing` |
| Receipt file | `reports/external/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF.json` (`receipt_sha256` `9bde7a32…`) | `reports/external/CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD.json` (`receipt_sha256` `8da277e1…`) |
| Explorer | https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF | https://stellar.expert/explorer/testnet/contract/CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD |

Both receipts are also bundled in the explorer (`web/data/reports/<id>.json`) and linked from the home-page comparison chips **“External contracts tested”** right below the two verified contracts. Their pages show `metadata_missing · not verifiable` with the exact CLI checks, and “Attestation history: 0 records on-chain”.

## Reconstruction steps (all verified in this build)

1. `bash scripts/build-release.sh` → archive `cf399f98…`; `verification-registry.wasm` `98723b87…`; `sample-counter.wasm` `f50d4c3f…`.
2. `bash scripts/deploy-testnet.sh` → deploy txs above; constructor args: `admin = attestor = GC44HOY…3GR`.
3. `node cli/bin/sourceproof.mjs attest <id> --network testnet --registry CCX5L44…3Q7H --source releases/sourceproof-v0.1.0-source.tar.gz --source-account sourceproof-deployer --method rebuild --report reports/<id>.json`
   - verify: `wasm_fetch pass · sep58_metadata pass · source_hash pass · toolchain_environment pass · rebuild pass (local toolchain, ~140–171 s) · byte_compare pass · build_attestation info (not_found)`
   - attest: registry `attest(...)` transaction above; `rebuild_log_sha256` = SHA-256 of the written receipt file (matches table above).
4. `node cli/bin/sourceproof.mjs snapshot --out web/data/snapshot.json --reports-dir web/data/reports` → web snapshot with 6 attestations / 4 contracts (2 attested + 2 external).

## What was checked on-chain after attestation

- `stats()` → `{ attestations: 6, contracts: 2, wasms: 2, revocations: 0 }`
- `list_recent(10)` → #6 sample-counter (`f50d4c3f…`), #5 verification-registry (`98723b87…`), then #4…#1; latest two `method = 1 (Rebuild)`, `revoked = false`; `rebuild_log_sha256` of #5/#6 equal `aa1d6773…` / `029baf5a…` and each raw receipt URL returns exactly those bytes.
- `get_latest` returns #5 / #6; `get_history` returns all three records per contract.

## Known honest caveats (see README "What is live vs. simulated")

- **No SEP-55 GitHub build attestation is published.** The current receipts (#5/#6) report `build_attestation.status = "not_found"` with detail “repository xuy227606-star/sourceproof is public; no SEP-55 GitHub build attestation is published for sha256:…”. SEP-55 is optional when a rebuild passes.
- Docker was not available in the build sandbox: rebuilds ran on the pinned local toolchain (`rustc 1.100.1`, `stellar 30.1.0`) which matches the recorded `rsver`/`cliver` and the `bldimg` image's bundled `RUST_VERSION=1.100.1`. The container path is implemented (`bldimg` + Docker) but was not executed here.
- The archive snapshot was taken at commit `a7e4205`. Later commits add docs, receipts, screenshots, CLI wording, external-contract examples and web explorer UI; no contract source or build input changed after the archive.
- External contracts listed above were only read from RPC; they are not ours and nothing was submitted to the registry for them.

## Superseded test deployments (not referenced anywhere)

While iterating, earlier testnet deployments of the same Wasm lineage were made with the same deployer key (`CALFZSRJ…DW3Z`, `CB7MWWV…AIF`, `CDWBPB3…DN`). Only the contracts in the table above are referenced by the repo, receipts, explorer snapshot and README.

## Independent re-verify (after publication)

Running `node cli/bin/sourceproof.mjs verify <sample-counter> --network testnet --json` with **no `--source` flag** downloads the archive from the SEP-58 `source_uri` on GitHub, verifies `source_sha256`, rebuilds in a clean directory and compares bytes:

- status `verified`, `byte_identical: true`, rebuilt == on-chain `f50d4c3f…`, rebuild 178.6 s, `build_attestation: not_found` (repo is public; no SEP-55 attestation is published).
- receipt saved as `docs/reverify-sample.json` (generated before the wording cleanup; its `receipt_sha256` is superseded by the clean receipts in `reports/`).

Negative tests (same CLI):

| Case | Result |
| --- | --- |
| Tampered source archive (1 bit flipped) on registry `CCX5L44…` | exit **1**, `status: failed`, `source_hash`: `TAMPERED/MISMATCH: archive sha256 d105a9f4… ≠ metadata source_sha256 cf399f98…` |
| Contract without SEP-58 metadata (`CBEBVBW5YHMNYJIK65WEK4AWVL4N3JS77CL5AB47ZJKHNBZFUILICENY`, testnet hello-world) | exit **2**, `status: metadata_missing` |
| External testnet contracts — Blend `CCEBVDYM…` and Soroswap `CCJUD55…` | exit **2**, `status: metadata_missing` (see table above) |
