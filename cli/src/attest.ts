// Submit a verification receipt to the on-chain Verification Registry.
//
// `sourceproof attest <contract-id>` runs the full verify pipeline, then calls
// `registry.attest(...)` via the Stellar CLI with the configured source
// account. The private key never enters this process: the stellar CLI reads it
// from its own keystore (e.g. `stellar keys generate <name> --network testnet`).

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { REPO_ROOT, resolveRegistryId } from "./config.ts";
import { verifyContract, type Receipt, type VerifyOptions } from "./verify.ts";

export interface AttestOptions extends VerifyOptions {
  registry?: string;
  sourceAccount?: string;
  method?: "rebuild" | "attestation" | "both";
  reportPath?: string;
  reportUri?: string;
  send?: boolean;
}

export interface AttestResult {
  attestation_id: string | null;
  tx_hash: string | null;
  report_path: string;
  report_uri: string;
  registry_id: string;
  attestor: string;
  receipt: Receipt;
  invoke_stdout: string;
  invoke_stderr: string;
  ok: boolean;
}

const METHOD_CODE: Record<string, number> = { rebuild: 1, attestation: 2, both: 3 };

export function computeReportUri(contractId: string, override?: string): string {
  if (override) return override;
  return `https://raw.githubusercontent.com/xuy227606-star/sourceproof/main/reports/${contractId}.json`;
}

export async function attestContract(opts: AttestOptions): Promise<AttestResult> {
  const networkName = opts.network.name;
  const registryId = resolveRegistryId(networkName, opts.registry);
  if (!registryId) {
    throw new Error(
      `no registry id for network '${networkName}': pass --registry <C...> or set SOURCEPROOF_REGISTRY (see deployments/${networkName}.json)`,
    );
  }
  const sourceAccount = opts.sourceAccount || process.env.SOURCEPROOF_ACCOUNT || "sourceproof-deployer";

  const receipt = await verifyContract(opts);
  const reportPath = opts.reportPath
    ? path.resolve(opts.reportPath)
    : path.join(REPO_ROOT, "reports", `${opts.contractId}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(receipt, null, 2) + "\n");

  if (receipt.status !== "verified") {
    return {
      attestation_id: null,
      tx_hash: null,
      report_path: reportPath,
      report_uri: computeReportUri(opts.contractId, opts.reportUri),
      registry_id: registryId,
      attestor: "",
      receipt,
      invoke_stdout: "",
      invoke_stderr: `verification did not pass (status=${receipt.status}); nothing was submitted`,
      ok: false,
    };
  }
  if (!receipt.metadata?.source_sha256 || !receipt.onchain_wasm_sha256) {
    throw new Error("receipt is missing source_sha256 or wasm hash");
  }

  const stellarBin = process.env.STELLAR_CLI || "stellar";
  const addr = spawnSync(stellarBin, ["keys", "address", sourceAccount], { encoding: "utf8" });
  if (addr.status !== 0) {
    throw new Error(`cannot resolve source account '${sourceAccount}': ${addr.stderr || addr.stdout}`);
  }
  const attestor = addr.stdout.trim().split("\n").pop()!.trim();
  if (!/^G[A-Z2-7]{55}$/.test(attestor)) throw new Error(`unexpected account address: ${attestor}`);

  const reportBytes = fs.readFileSync(reportPath);
  const rebuildLogSha = createHash("sha256").update(reportBytes).digest("hex");
  const reportUri = computeReportUri(opts.contractId, opts.reportUri);
  const method = METHOD_CODE[opts.method || "rebuild"] ?? 1;
  const sourceUri = receipt.metadata.source_uri || opts.source || reportUri;

  const args = [
    "contract",
    "invoke",
    "--id",
    registryId,
    "--source-account",
    sourceAccount,
    "--network",
    networkName,
    "--",
    "attest",
    "--attestor",
    attestor,
    "--contract_id",
    opts.contractId,
    "--wasm_hash",
    receipt.onchain_wasm_sha256,
    "--method",
    String(method),
    "--source_sha256",
    receipt.metadata.source_sha256,
    "--source_uri",
    sourceUri,
    "--rebuild_log_sha256",
    rebuildLogSha,
    "--report_uri",
    reportUri,
  ];
  if (opts.send === false) {
    return {
      attestation_id: null,
      tx_hash: null,
      report_path: reportPath,
      report_uri: reportUri,
      registry_id: registryId,
      attestor,
      receipt,
      invoke_stdout: "DRY RUN — would run: " + [stellarBin, ...args].join(" "),
      invoke_stderr: "",
      ok: true,
    };
  }

  const res = spawnSync(stellarBin, args, { encoding: "utf8", timeout: 180_000 });
  const stdout = res.stdout || "";
  const stderr = res.stderr || "";
  let attestationId: string | null = null;
  const idMatch = /"1"\s*:\s*(\d+)|^\s*(\d+)\s*$/m.exec(stdout);
  if (idMatch) attestationId = idMatch[1] || idMatch[2] || null;
  let txHash: string | null = null;
  const txMatch = /([0-9a-f]{64})/.exec(stdout + "\n" + stderr);
  if (txMatch) txHash = txMatch[1];

  return {
    attestation_id: attestationId,
    tx_hash: txHash,
    report_path: reportPath,
    report_uri: reportUri,
    registry_id: registryId,
    attestor,
    receipt,
    invoke_stdout: stdout,
    invoke_stderr: stderr,
    ok: res.status === 0,
  };
}
