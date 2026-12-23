#!/usr/bin/env bash
# Deploy the SourceProof contracts to Stellar testnet with a dedicated
# deployer key, and write deployments/testnet.json.
#
# Never use a key that holds real funds: this script targets testnet only.
#   ./scripts/deploy-testnet.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

NETWORK="${NETWORK:-testnet}"
KEY="${KEY:-sourceproof-deployer}"
OUT="deployments/${NETWORK}.json"

if [ ! -f releases/verification-registry.wasm ] || [ ! -f releases/sample-counter.wasm ]; then
  echo "error: releases/*.wasm not found — run ./scripts/build-release.sh first" >&2
  exit 1
fi

if ! stellar keys address "$KEY" >/dev/null 2>&1; then
  echo "==> creating + funding testnet key '${KEY}'"
  stellar keys generate "$KEY" --network "$NETWORK" --fund
fi
ADDR="$(stellar keys address "$KEY" | tail -1)"
echo "==> deployer/admin/attestor: ${ADDR}"

REG_WASM_SHA="$(sha256sum releases/verification-registry.wasm | awk '{print $1}')"
SAMPLE_WASM_SHA="$(sha256sum releases/sample-counter.wasm | awk '{print $1}')"

echo "==> deploying verification-registry (constructor: admin, attestors=[deployer])"
REG_OUT="$(stellar contract deploy \
  --wasm releases/verification-registry.wasm \
  --source "$KEY" --network "$NETWORK" \
  -- --admin "$ADDR" --attestors "[\"$ADDR\"]" 2>&1)"
echo "$REG_OUT" | tail -5
REG_ID="$(echo "$REG_OUT" | grep -oE 'C[A-Z2-7]{55}' | head -1)"
[ -n "$REG_ID" ] || { echo "failed to parse registry contract id" >&2; exit 1; }
echo "==> verification-registry: ${REG_ID}"

echo "==> deploying sample-counter"
SAMPLE_OUT="$(stellar contract deploy \
  --wasm releases/sample-counter.wasm \
  --source "$KEY" --network "$NETWORK" 2>&1)"
echo "$SAMPLE_OUT" | tail -5
SAMPLE_ID="$(echo "$SAMPLE_OUT" | grep -oE 'C[A-Z2-7]{55}' | head -1)"
[ -n "$SAMPLE_ID" ] || { echo "failed to parse sample contract id" >&2; exit 1; }
echo "==> sample-counter: ${SAMPLE_ID}"

mkdir -p deployments
cat > "$OUT" <<JSON
{
  "network": "${NETWORK}",
  "deployer": "${ADDR}",
  "registry_id": "${REG_ID}",
  "registry": {
    "contract_id": "${REG_ID}",
    "wasm_sha256": "${REG_WASM_SHA}"
  },
  "contracts": {
    "sample-counter": {
      "contract_id": "${SAMPLE_ID}",
      "wasm_sha256": "${SAMPLE_WASM_SHA}"
    }
  },
  "deployed_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
JSON
echo "==> wrote ${OUT}"
