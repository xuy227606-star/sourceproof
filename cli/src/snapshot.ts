// Build the static JSON snapshot the web explorer falls back to when the
// live RPC is unreachable. Everything in the snapshot is read live from the
// registry contract and the contracts it references.

import * as fs from "node:fs";
import * as path from "node:path";

import {
  fetchContractWasm,
  readRegistryRecent,
  readRegistryStats,
  resolveNetwork,
  type RegistryAttestation,
  type RegistryStats,
} from "./rpc.ts";
import { parseWasmMeta, summarizeMeta, validateSep58, type Sep58Meta } from "./wasm-meta.ts";

export interface SnapshotContract {
  contract_id: string;
  wasm_hash: string | null;
  wasm_size: number | null;
  meta: (Sep58Meta & { warnings: string[] }) | null;
  receipt: unknown | null;
  latest_attestation_id: string | null;
}

export interface Snapshot {
  schema: "sourceproof.snapshot/v1";
  generated_at: string;
  network: string;
  rpc_url: string;
  registry_id: string;
  stats: RegistryStats | null;
  attestations: RegistryAttestation[];
  contracts: Record<string, SnapshotContract>;
  errors: string[];
}

export interface SnapshotOptions {
  network: string;
  registryId: string;
  outPath: string;
  limit?: number;
  reportsDir?: string;
}

export async function buildSnapshot(opts: SnapshotOptions): Promise<Snapshot> {
  const net = resolveNetwork(opts.network);
  const errors: string[] = [];
  const snapshot: Snapshot = {
    schema: "sourceproof.snapshot/v1",
    generated_at: new Date().toISOString(),
    network: net.name,
    rpc_url: net.rpcUrl,
    registry_id: opts.registryId,
    stats: null,
    attestations: [],
    contracts: {},
    errors,
  };
  try {
    snapshot.stats = await readRegistryStats(net.rpcUrl, opts.registryId);
  } catch (e) {
    errors.push(`stats: ${(e as Error).message}`);
  }
  try {
    snapshot.attestations = await readRegistryRecent(net.rpcUrl, opts.registryId, opts.limit ?? 50);
  } catch (e) {
    errors.push(`list_recent: ${(e as Error).message}`);
  }

  const ids = new Set<string>();
  for (const a of snapshot.attestations) if (a?.contract_id) ids.add(a.contract_id);
  // Also include any contract that has a bundled receipt.
  const reportsDir = opts.reportsDir ?? path.join(path.dirname(opts.outPath), "reports");
  const receiptByContract = new Map<string, unknown>();
  if (fs.existsSync(reportsDir)) {
    for (const f of fs.readdirSync(reportsDir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const r = JSON.parse(fs.readFileSync(path.join(reportsDir, f), "utf8")) as {
          contract_id?: string;
        };
        if (r.contract_id && /^C[A-Z2-7]{55}$/.test(r.contract_id)) {
          receiptByContract.set(r.contract_id, r);
          ids.add(r.contract_id);
        }
      } catch {
        /* ignore malformed report */
      }
    }
  }

  for (const cid of ids) {
    const entry: SnapshotContract = {
      contract_id: cid,
      wasm_hash: null,
      wasm_size: null,
      meta: null,
      receipt: receiptByContract.get(cid) ?? null,
      latest_attestation_id: null,
    };
    const latest = snapshot.attestations.find((a) => a.contract_id === cid);
    if (latest) entry.latest_attestation_id = latest.id;
    try {
      const w = await fetchContractWasm(net.rpcUrl, cid);
      entry.wasm_hash = w.wasmHash;
      entry.wasm_size = w.size;
      try {
        const m = summarizeMeta(parseWasmMeta(w.wasm));
        entry.meta = { ...m, warnings: validateSep58(m) };
      } catch (e) {
        errors.push(`${cid} meta: ${(e as Error).message}`);
      }
    } catch (e) {
      errors.push(`${cid} wasm: ${(e as Error).message}`);
    }
    snapshot.contracts[cid] = entry;
  }

  fs.mkdirSync(path.dirname(path.resolve(opts.outPath)), { recursive: true });
  fs.writeFileSync(opts.outPath, JSON.stringify(snapshot, null, 2) + "\n");
  return snapshot;
}
