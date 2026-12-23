// End-to-end checks against live Stellar testnet deployments.
//
//   cd cli && node test/e2e.mjs
//
// Requires: network access to Stellar testnet RPC, `stellar` CLI 30.1.0 and
// rustc 1.100.1 on PATH, and the source archive in releases/.
// Reads contract ids from ../deployments/testnet.json.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const CLI = path.join(ROOT, "cli", "bin", "sourceproof.mjs");
const ARCHIVE = path.join(ROOT, "releases", "sourceproof-v0.1.0-source.tar.gz");

function runCli(args) {
  const res = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  return res;
}

const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", "testnet.json"), "utf8"));
const targets = [dep.registry_id, dep.contracts["sample-counter"].contract_id];

let failures = 0;
for (const cid of targets) {
  process.stdout.write(`\n=== positive: verify ${cid} ===\n`);
  const res = runCli(["verify", cid, "--network", "testnet", "--source", ARCHIVE, "--json", "--skip-github"]);
  if (res.status !== 0) {
    console.error(res.stdout.slice(-2000), res.stderr.slice(-2000));
    failures++;
    continue;
  }
  const receipt = JSON.parse(res.stdout);
  assert.equal(receipt.status, "verified");
  assert.equal(receipt.byte_identical, true);
  assert.equal(receipt.onchain_wasm_sha256, receipt.rebuilt_wasm_sha256);
  assert.equal(receipt.source.hash_match, true);
  assert.equal(receipt.source.archive_sha256, receipt.metadata.source_sha256);
  console.log(
    `PASS ${cid}: onchain=rebuilt=${receipt.onchain_wasm_sha256.slice(0, 16)}… (${receipt.onchain_wasm_size} B), source archive sha256 matched`,
  );
}

// ---- negative: tampered source archive must fail at source_hash -----------
{
  process.stdout.write("\n=== negative: tampered source archive ===\n");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sourceproof-tamper-"));
  const tariff = fs.readFileSync(ARCHIVE);
  // flip one byte in the middle of the archive (still a valid gzip file)
  const tampered = Buffer.from(tariff);
  const at = Math.floor(tampered.length / 2);
  tampered[at] ^= 0x01;
  const tamperedPath = path.join(tmp, "tampered-source.tar.gz");
  fs.writeFileSync(tamperedPath, tampered);
  const res = runCli(["verify", targets[0], "--network", "testnet", "--source", tamperedPath, "--json", "--skip-github"]);
  assert.equal(res.status, 1, "tampered archive must exit 1");
  const receipt = JSON.parse(res.stdout);
  assert.equal(receipt.status, "failed");
  assert.equal(receipt.source.hash_match, false);
  const sourceCheck = receipt.checks.find((c) => c.id === "source_hash");
  assert.equal(sourceCheck.status, "fail");
  assert.match(sourceCheck.detail, /TAMPERED\/MISMATCH/);
  console.log(`PASS negative: tampered archive sha256 ${receipt.source.archive_sha256.slice(0, 16)}… ≠ ${receipt.metadata.source_sha256.slice(0, 16)}… → FAIL`);
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- negative: unknown contract / non-SEP58 contract ----------------------
{
  process.stdout.write("\n=== negative: contract without SEP-58 metadata ===\n");
  // the registry is fine; use a deliberately non-SEP-58 address only if provided
  const envCid = process.env.SOURCEPROOF_NON_SEP58_CONTRACT;
  if (envCid) {
    const res = runCli(["verify", envCid, "--network", "testnet", "--json", "--skip-github", "--no-rebuild"]);
    assert.equal(res.status, 2, "contract without source_sha256 must exit 2");
    console.log(`PASS negative: ${envCid} → metadata_missing (exit 2)`);
  } else {
    console.log("SKIP: set SOURCEPROOF_NON_SEP58_CONTRACT to a Wasm contract without SEP-58 metadata");
  }
}

if (failures) {
  console.error(`\n${failures} positive verification(s) failed`);
  process.exit(1);
}
console.log("\nAll end-to-end checks passed.");
