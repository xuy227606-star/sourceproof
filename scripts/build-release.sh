#!/usr/bin/env bash
# Build the reproducible source archive (SEP-58 source_sha256) and the
# metadata-embedded Wasm for every contract in the workspace.
#
# Run from a CLEAN checkout (no releases/ artifacts): the archive is the
# working tree honoring .gitignore, so previously produced release files would
# otherwise be archived too and change source_sha256.
#
#   ./scripts/build-release.sh
#
# Environment overrides:
#   VERSION=v0.1.0
#   IMAGE=docker.io/stellar/stellar-cli:30.1.0@sha256:<digest>   (recorded as SEP-58 bldimg)
#   SOURCE_URI=https://.../releases/sourceproof-v0.1.0-source.tar.gz
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VERSION="${VERSION:-v0.1.0}"
IMAGE="${IMAGE:-docker.io/stellar/stellar-cli:30.1.0@sha256:e52b73bd1ddd4509663ce0ce9f962801361076af62e6a474dab2f271f49c6ca5}"
ARCHIVE="releases/sourceproof-${VERSION}-source.tar.gz"
SOURCE_URI="${SOURCE_URI:-https://raw.githubusercontent.com/xuy227606-star/sourceproof/main/${ARCHIVE}}"
PACKAGES="${PACKAGES:-verification-registry sample-counter}"

rm -rf releases
mkdir -p releases

echo "==> archiving source tree → ${ARCHIVE}"
stellar contract build archive --out-file "${ARCHIVE}"
SHA="$(sha256sum "${ARCHIVE}" | awk '{print $1}')"
echo "==> source_sha256 = ${SHA}"

for pkg in ${PACKAGES}; do
  echo "==> building ${pkg} with SEP-58 metadata"
  stellar contract build \
    --package="${pkg}" \
    --locked \
    --meta "bldimg=${IMAGE}" \
    --meta "bldopt=--package=${pkg}" \
    --meta "bldopt=--locked" \
    --meta "source_uri=${SOURCE_URI}" \
    --meta "source_sha256=${SHA}" \
    --meta "source_repo=github:xuy227606-star/sourceproof"
  bin="${pkg//-/_}.wasm"
  cp "target/wasm32v1-none/release/${bin}" "releases/${pkg}.wasm"
  echo "    releases/${pkg}.wasm  sha256=$(sha256sum "releases/${pkg}.wasm" | awk '{print $1}')"
done

echo "==> done. source_sha256=${SHA}"
