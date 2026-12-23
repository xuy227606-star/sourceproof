// Registry / deployment lookup.
//
// Deployment records live in `<repo>/deployments/<network>.json` (written by
// scripts/deploy-testnet.sh and committed next to the source). The CLI can
// also take --registry or SOURCEPROOF_REGISTRY.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..", "..");

export interface DeploymentRecord {
  network: string;
  registry_id: string;
  deployer: string;
  contracts?: Record<string, { contract_id?: string; wasm_sha256?: string; deploy_tx?: string }>;
  [k: string]: unknown;
}

export function loadDeployment(network: string): DeploymentRecord | null {
  const p = path.join(REPO_ROOT, "deployments", `${network}.json`);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as DeploymentRecord;
  } catch {
    return null;
  }
}

export function resolveRegistryId(network: string, override?: string): string | undefined {
  if (override) return override;
  if (process.env.SOURCEPROOF_REGISTRY) return process.env.SOURCEPROOF_REGISTRY;
  const d = loadDeployment(network);
  return d?.registry_id;
}
