#!/usr/bin/env bash
# Attest the deployed contracts on-chain using the SourceProof CLI:
#   verify  (fetch Wasm → parse SEP-58 meta → check archive SHA-256 → clean rebuild → byte compare)
#   attest  (write the receipt into the Verification Registry)
#
#   ./scripts/attest-testnet.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

NETWORK="${NETWORK:-testnet}"
KEY="${KEY:-sourceproof-deployer}"
DEP="deployments/${NETWORK}.json"
[ -f "$DEP" ] || { echo "error: ${DEP} missing — run ./scripts/deploy-testnet.sh first" >&2; exit 1; }

REG_ID="$(node -e "console.log(JSON.parse(require('fs').readFileSync('${DEP}','utf8')).registry_id)")"
SAMPLE_ID="$(node -e "console.log(JSON.parse(require('fs').readFileSync('${DEP}','utf8')).contracts['sample-counter'].contract_id)")"
ARCHIVE="releases/sourceproof-v0.1.0-source.tar.gz"

export SOURCEPROOF_ACCOUNT="${KEY}"
export STELLAR_CLI="${STELLAR_CLI:-stellar}"

echo "==> attesting verification-registry ${REG_ID} (self-attestation)"
node cli/bin/sourceproof.mjs attest "$REG_ID" \
  --network "$NETWORK" \
  --registry "$REG_ID" \
  --source "$ARCHIVE" \
  --source-account "$KEY" \
  --method rebuild \
  --report "reports/${REG_ID}.json"

echo "==> attesting sample-counter ${SAMPLE_ID}"
node cli/bin/sourceproof.mjs attest "$SAMPLE_ID" \
  --network "$NETWORK" \
  --registry "$REG_ID" \
  --source "$ARCHIVE" \
  --source-account "$KEY" \
  --method rebuild \
  --report "reports/${SAMPLE_ID}.json"
