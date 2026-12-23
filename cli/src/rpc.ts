// Stellar RPC client: fetch on-chain Wasm, read contract state, simulate views.
// Uses only the built-in fetch and the zero-dependency XDR codec in xdr.ts.

import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  buildSimulateEnvelope,
  decodeScVal,
  ledgerKeyContractCode,
  ledgerKeyContractInstance,
  parseContractCodeEntry,
  parseContractInstanceEntry,
  scValToJs,
  scvAddressContract,
  scvU32,
  scvVoid,
  Reader,
  type ScVal,
} from "./xdr.ts";

export interface NetworkConfig {
  name: string;
  rpcUrl: string;
  networkPassphrase: string;
  expertBase: string;
}

export const NETWORKS: Record<string, NetworkConfig> = {
  testnet: {
    name: "testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    expertBase: "https://stellar.expert/explorer/testnet",
  },
  mainnet: {
    name: "mainnet",
    rpcUrl: "https://soroban-mainnet.stellar.org",
    networkPassphrase: "Public Global Stellar Network ; September 2015",
    expertBase: "https://stellar.expert/explorer/public",
  },
  futurenet: {
    name: "futurenet",
    rpcUrl: "https://rpc-futurenet.stellar.org",
    networkPassphrase: "Test SDF Future Network ; October 2022",
    expertBase: "https://stellar.expert/explorer/futurenet",
  },
};

export const USER_AGENT = "sourceproof-cli/0.1.0 (+https://github.com/xuy227606-star/sourceproof)";

export function resolveNetwork(networkOrUrl: string): NetworkConfig {
  if (NETWORKS[networkOrUrl]) return NETWORKS[networkOrUrl];
  if (/^https?:\/\//.test(networkOrUrl)) {
    return {
      name: networkOrUrl,
      rpcUrl: networkOrUrl,
      networkPassphrase: NETWORKS.testnet.networkPassphrase,
      expertBase: NETWORKS.testnet.expertBase,
    };
  }
  throw new Error(`unknown network '${networkOrUrl}' (use testnet, mainnet, futurenet or an https RPC URL)`);
}

export class RpcError extends Error {
  method: string;
  code: number;
  constructor(method: string, code: number, message: string) {
    super(`RPC ${method} error ${code}: ${message}`);
    this.method = method;
    this.code = code;
  }
}

export async function rpcCall<T = unknown>(rpcUrl: string, method: string, params: unknown): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`RPC ${method} HTTP ${res.status} ${res.statusText}`);
  }
  const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
  if (body.error) throw new RpcError(method, body.error.code, body.error.message);
  if (body.result === undefined) throw new Error(`RPC ${method}: empty result`);
  return body.result;
}

interface LedgerEntryJson {
  key: string;
  xdr: string;
  lastModifiedLedgerSeq?: number;
  liveUntilLedgerSeq?: number;
}

interface GetLedgerEntriesResult {
  entries: LedgerEntryJson[] | null;
  latestLedger: number;
}

async function getLedgerEntry(rpcUrl: string, key: Uint8Array): Promise<LedgerEntryJson | null> {
  const result = await rpcCall<GetLedgerEntriesResult>(rpcUrl, "getLedgerEntries", {
    keys: [bytesToBase64(key)],
  });
  if (!result.entries || result.entries.length === 0) return null;
  return result.entries[0];
}

export interface OnChainWasm {
  contractId: string;
  /** sha256 hex of the on-chain Wasm bytes (also the Wasm's ledger key). */
  wasmHash: string;
  /** sha256 hex computed locally from the fetched bytes (cross-check). */
  computedHash: string;
  wasm: Uint8Array;
  size: number;
  liveUntilLedgerSeq?: number;
  lastModifiedLedgerSeq?: number;
  instanceExecutableIsWasm: boolean;
}

/** Fetch a contract's instance entry to find its Wasm hash, then fetch the Wasm code. */
export async function fetchContractWasm(rpcUrl: string, contractId: string): Promise<OnChainWasm> {
  const inst = await getLedgerEntry(rpcUrl, ledgerKeyContractInstance(contractId));
  if (!inst) {
    throw new Error(`contract ${contractId} not found on this network (no contract instance entry)`);
  }
  const parsed = parseContractInstanceEntry(base64ToBytes(inst.xdr));
  if (!parsed.wasmHash) {
    throw new Error(`contract ${contractId} does not execute Wasm (stellar-asset / external executable)`);
  }
  const codeEntry = await getLedgerEntry(rpcUrl, ledgerKeyContractCode(parsed.wasmHash));
  if (!codeEntry) {
    throw new Error(`Wasm code entry ${parsed.wasmHash} not found (is it archived? try: stellar contract restore)`);
  }
  const code = parseContractCodeEntry(base64ToBytes(codeEntry.xdr));
  const { createHash } = await import("node:crypto");
  const computedHash = createHash("sha256").update(code.code).digest("hex");
  return {
    contractId,
    wasmHash: parsed.wasmHash,
    computedHash,
    wasm: code.code,
    size: code.code.length,
    liveUntilLedgerSeq: codeEntry.liveUntilLedgerSeq,
    lastModifiedLedgerSeq: codeEntry.lastModifiedLedgerSeq,
    instanceExecutableIsWasm: true,
  };
}

export interface SimulateResult {
  retval?: ScVal;
  js: unknown;
  ledger?: number;
}

/** Simulate a read-only contract call and decode the return value. */
export async function simulateView(
  rpcUrl: string,
  contractId: string,
  fnName: string,
  args: ScVal[] = [],
): Promise<SimulateResult> {
  const transaction = buildSimulateEnvelope(contractId, fnName, args);
  const result = await rpcCall<{
    results?: Array<{ xdr?: string; auth?: string[] }>;
    error?: string;
    latestLedger?: number;
  }>(rpcUrl, "simulateTransaction", { transaction });
  if (result.error) throw new Error(`simulateTransaction error: ${result.error}`);
  const first = result.results && result.results[0];
  if (!first || !first.xdr) {
    return { js: null, ledger: result.latestLedger };
  }
  const retval = decodeScVal(new Reader(base64ToBytes(first.xdr)));
  return { retval, js: scValToJs(retval), ledger: result.latestLedger };
}

// ---- SourceProof verification registry (typed helpers) --------------------

export interface RegistryStats {
  attestations: string;
  revocations: string;
  contracts: string;
  wasms: string;
}

export interface RegistryAttestation {
  id: string;
  contract_id: string;
  wasm_hash: string;
  method: number;
  source_sha256: string;
  source_uri: string;
  rebuild_log_sha256: string;
  report_uri: string;
  attestor: string;
  verified_at: string;
  revoked: boolean;
  revoke_reason: string;
}

export async function readRegistryStats(rpcUrl: string, registryId: string): Promise<RegistryStats> {
  const r = await simulateView(rpcUrl, registryId, "stats", []);
  return r.js as RegistryStats;
}

export async function readRegistryRecent(rpcUrl: string, registryId: string, limit = 50): Promise<RegistryAttestation[]> {
  const r = await simulateView(rpcUrl, registryId, "list_recent", [scvU32(limit)]);
  return (r.js as RegistryAttestation[]) || [];
}

export async function readRegistryLatest(rpcUrl: string, registryId: string, contractId: string): Promise<RegistryAttestation | null> {
  const r = await simulateView(rpcUrl, registryId, "get_latest", [scvAddressContract(contractId)]);
  return (r.js as RegistryAttestation | null) || null;
}

export async function readRegistryHistory(rpcUrl: string, registryId: string, contractId: string): Promise<RegistryAttestation[]> {
  const r = await simulateView(rpcUrl, registryId, "get_history", [scvAddressContract(contractId)]);
  return (r.js as RegistryAttestation[]) || [];
}

export async function readRegistryAttestation(rpcUrl: string, registryId: string, id: number): Promise<RegistryAttestation | null> {
  const r = await simulateView(rpcUrl, registryId, "get_attestation", [scvU32(id)]);
  return (r.js as RegistryAttestation | null) || null;
}

export function hexFromBytes(b: Uint8Array): string {
  return bytesToHex(b);
}

export { scvVoid };
