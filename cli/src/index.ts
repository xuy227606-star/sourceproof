#!/usr/bin/env node
// sourceproof — command line entry point.

import * as fs from "node:fs";

import { attestContract } from "./attest.ts";
import { buildSnapshot } from "./snapshot.ts";
import {
  readRegistryRecent,
  readRegistryStats,
  resolveNetwork,
} from "./rpc.ts";
import { resolveRegistryId } from "./config.ts";
import { formatReceipt, TOOL_VERSION, verifyContract } from "./verify.ts";
import { parseWasmMeta, summarizeMeta, validateSep58 } from "./wasm-meta.ts";

interface Parsed {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  "network",
  "rpc-url",
  "source",
  "report",
  "report-uri",
  "registry",
  "source-account",
  "method",
  "image",
  "out",
  "limit",
  "reports-dir",
  "work-dir",
]);

function parseArgs(argv: string[]): Parsed {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      if (eq >= 0) {
        flags[name] = a.slice(eq + 1);
      } else if (VALUE_FLAGS.has(name) && i + 1 < argv.length) {
        flags[name] = argv[++i];
      } else {
        flags[name] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd: positional.shift() || "", positional, flags };
}

function str(flags: Record<string, string | boolean>, name: string): string | undefined {
  const v = flags[name];
  return typeof v === "string" ? v : undefined;
}

const HELP = `sourceproof ${TOOL_VERSION} — reproducible source verification for Soroban contracts

USAGE
  sourceproof verify <contract-id> [options]
  sourceproof attest <contract-id> [options]
  sourceproof check-meta <wasm-file> [--json]
  sourceproof info [--network testnet] [--registry C...] [--limit N]
  sourceproof snapshot --out web/data/snapshot.json [--registry C...]

VERIFY OPTIONS
  --network <testnet|mainnet|futurenet|https://rpc...>   (default: testnet)
  --source <path-or-https-url>   source archive (default: SEP-58 source_uri in the Wasm)
  --no-rebuild                   stop after metadata + source hash (no build)
  --image <docker-image>         rebuild in a container instead of the local toolchain
  --json                         print the JSON receipt on stdout
  --out <file>                   also write the JSON receipt to a file
  --keep-temp                    keep the extracted source tree for inspection
  --work-dir <dir>               where to extract + rebuild (default: $SOURCEPROOF_WORK_DIR or OS tmpdir)
  --skip-github                  skip the SEP-55 build-attestation check

ATTEST OPTIONS (verify options + )
  --registry <C...>              verification registry contract (default: deployments/<network>.json)
  --source-account <stellar-key> local identity that signs the attestation
  --method <rebuild|attestation|both>
  --report <file>                where to write the JSON receipt (default: reports/<contract-id>.json)
  --report-uri <uri>             report_uri recorded on-chain
  --dry-run                      verify only; print the invoke command without sending

EXIT CODES
  0  verified (or verified_source_only / dry run ok)
  1  verification failed
  2  metadata missing / not a SEP-58 contract
  3  usage error
`;

function exitCodeForStatus(status: string): number {
  if (status === "verified" || status === "verified_source_only") return 0;
  if (status === "metadata_missing") return 2;
  return 1;
}

async function main(): Promise<void> {
  const { cmd, positional, flags } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === "help" || flags.help) {
    console.log(HELP);
    process.exitCode = cmd ? 0 : 3;
    return;
  }
  if (cmd === "--version" || cmd === "version") {
    console.log(`sourceproof ${TOOL_VERSION}`);
    return;
  }

  if (cmd === "verify") {
    const contractId = positional[0];
    if (!contractId) {
      console.error("missing <contract-id>");
      process.exitCode = 3;
      return;
    }
    const network = resolveNetwork(str(flags, "network") || "testnet");
    if (str(flags, "rpc-url")) network.rpcUrl = str(flags, "rpc-url") as string;
    const receipt = await verifyContract({
      contractId,
      network,
      source: str(flags, "source"),
      noRebuild: !!flags["no-rebuild"],
      image: str(flags, "image"),
      keepTemp: !!flags["keep-temp"],
      skipGithub: !!flags["skip-github"],
      workRoot: str(flags, "work-dir"),
    });
    if (str(flags, "out")) fs.writeFileSync(str(flags, "out") as string, JSON.stringify(receipt, null, 2) + "\n");
    if (flags.json) console.log(JSON.stringify(receipt, null, 2));
    else console.log(formatReceipt(receipt));
    process.exitCode = exitCodeForStatus(receipt.status);
    return;
  }

  if (cmd === "check-meta") {
    const wasmPath = positional[0];
    if (!wasmPath) {
      console.error("missing <wasm-file>");
      process.exitCode = 3;
      return;
    }
    const wasm = new Uint8Array(fs.readFileSync(wasmPath));
    const entries = parseWasmMeta(wasm);
    const meta = summarizeMeta(entries);
    const warnings = validateSep58(meta);
    if (flags.json) {
      console.log(JSON.stringify({ wasm: wasmPath, size: wasm.length, metadata: meta, warnings }, null, 2));
    } else {
      console.log(`wasm   : ${wasmPath} (${wasm.length} bytes)`);
      console.log(`entries: ${entries.length}`);
      for (const e of entries) console.log(`  ${e.key} = ${e.val}`);
      for (const w of warnings) console.log(`⚠️  ${w}`);
    }
    process.exitCode = entries.length ? 0 : 2;
    return;
  }

  if (cmd === "attest") {
    const contractId = positional[0];
    if (!contractId) {
      console.error("missing <contract-id>");
      process.exitCode = 3;
      return;
    }
    const network = resolveNetwork(str(flags, "network") || "testnet");
    const res = await attestContract({
      contractId,
      network,
      source: str(flags, "source"),
      image: str(flags, "image"),
      keepTemp: !!flags["keep-temp"],
      skipGithub: !!flags["skip-github"],
      workRoot: str(flags, "work-dir"),
      registry: str(flags, "registry"),
      sourceAccount: str(flags, "source-account"),
      method: (str(flags, "method") as "rebuild" | "attestation" | "both" | undefined) || "rebuild",
      reportPath: str(flags, "report"),
      reportUri: str(flags, "report-uri"),
      send: flags["dry-run"] ? false : undefined,
    });
    if (!flags.json) console.log(formatReceipt(res.receipt));
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log("");
      console.log(`registry : ${res.registry_id}`);
      console.log(`attestor : ${res.attestor || "(not submitted)"}`);
      console.log(`report   : ${res.report_path}`);
      console.log(`report_uri: ${res.report_uri}`);
      if (flags["dry-run"]) {
        console.log(res.invoke_stdout);
      } else if (res.ok) {
        console.log(`attestation id: ${res.attestation_id ?? "(see invoke output)"}`);
        if (res.tx_hash) console.log(`tx hash       : ${res.tx_hash}`);
      } else {
        console.error(res.invoke_stderr || res.invoke_stdout || "attest failed");
      }
    }
    process.exitCode = res.ok ? 0 : 1;
    return;
  }

  if (cmd === "info") {
    const network = resolveNetwork(str(flags, "network") || "testnet");
    const registryId = resolveRegistryId(network.name, str(flags, "registry"));
    if (!registryId) {
      console.error(`no registry id for ${network.name}; pass --registry <C...>`);
      process.exitCode = 3;
      return;
    }
    const limit = Number(str(flags, "limit") || 10);
    const stats = await readRegistryStats(network.rpcUrl, registryId);
    const recent = await readRegistryRecent(network.rpcUrl, registryId, limit);
    if (flags.json) {
      console.log(JSON.stringify({ registry: registryId, network: network.name, stats, recent }, null, 2));
    } else {
      console.log(`registry ${registryId} on ${network.name}`);
      console.log(`stats   : attestations=${stats.attestations} contracts=${stats.contracts} wasms=${stats.wasms} revocations=${stats.revocations}`);
      for (const a of recent) {
        console.log(
          `  #${a.id} ${a.contract_id} wasm ${String(a.wasm_hash).slice(0, 12)}… src ${String(a.source_sha256).slice(0, 12)}… method ${a.method}${a.revoked ? " [REVOKED]" : ""} @ ${a.verified_at}`,
        );
      }
    }
    return;
  }

  if (cmd === "snapshot") {
    const network = resolveNetwork(str(flags, "network") || "testnet");
    const registryId = resolveRegistryId(network.name, str(flags, "registry"));
    if (!registryId) {
      console.error(`no registry id for ${network.name}; pass --registry <C...>`);
      process.exitCode = 3;
      return;
    }
    const outPath = str(flags, "out") || "web/data/snapshot.json";
    const snap = await buildSnapshot({
      network: network.name,
      registryId,
      outPath,
      limit: Number(str(flags, "limit") || 50),
      reportsDir: str(flags, "reports-dir"),
    });
    console.log(
      `snapshot written to ${outPath}: ${snap.attestations.length} attestations, ${Object.keys(snap.contracts).length} contracts` +
        (snap.errors.length ? `, ${snap.errors.length} warnings` : ""),
    );
    if (snap.errors.length) console.error(snap.errors.join("\n"));
    return;
  }

  console.error(`unknown command '${cmd}'. Run: sourceproof --help`);
  process.exitCode = 3;
}

main().catch((e) => {
  console.error(`sourceproof: ${(e as Error).stack || e}`);
  process.exitCode = 1;
});
