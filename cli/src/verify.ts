// SourceProof verification pipeline.
//
//   fetch on-chain Wasm  →  parse SEP-46/55/58 meta  →  fetch + hash source archive
//   →  clean-dir rebuild with recorded toolchain  →  byte-for-byte hash compare
//   →  verify optional SEP-55 GitHub build attestation signature  →  JSON receipt

import { createHash } from "node:crypto";
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { fetchContractWasm, rpcCall, type NetworkConfig, type OnChainWasm } from "./rpc.ts";
import {
  buildCommandFromMeta,
  metaReplayArgs,
  parseWasmMeta,
  summarizeMeta,
  validateSep58,
  type MetaEntry,
  type Sep58Meta,
} from "./wasm-meta.ts";

export const TOOL_VERSION = "0.1.0";

export type CheckStatus = "pass" | "fail" | "warn" | "skip" | "info";

export interface Check {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
}

export interface Receipt {
  schema: "sourceproof.receipt/v1";
  tool: string;
  tool_version: string;
  generated_at: string;
  network: string;
  rpc_url: string;
  contract_id: string;
  status: "verified" | "verified_source_only" | "failed" | "metadata_missing";
  onchain_wasm_sha256: string | null;
  onchain_wasm_size: number | null;
  rebuilt_wasm_sha256: string | null;
  rebuilt_wasm_size: number | null;
  byte_identical: boolean | null;
  first_diff_offset: number | null;
  metadata: (Sep58Meta & { warnings: string[] }) | null;
  source: {
    uri: string | null;
    archive_sha256: string | null;
    expected_sha256: string | null;
    hash_match: boolean | null;
    bytes: number | null;
  };
  rebuild: {
    method: "container" | "local-toolchain" | "skipped";
    command: string[] | null;
    exit_code: number | null;
    duration_ms: number | null;
    environment: {
      stellar_version: string | null;
      rustc_version: string | null;
      expected_cliver: string | null;
      expected_rsver: string | null;
      environment_match: boolean | null;
    };
    stdout_tail: string | null;
    stderr_tail: string | null;
  };
  build_attestation: {
    repo: string | null;
    status: "verified" | "not_found" | "failed" | "unavailable" | "skipped";
    detail: string;
  };
  checks: Check[];
  receipt_sha256: string;
  execution_command: string;
}

export interface VerifyOptions {
  contractId: string;
  network: NetworkConfig;
  /** Local path or https URL of the source archive. Defaults to SEP-58 source_uri. */
  source?: string;
  noRebuild?: boolean;
  /** Force container (docker) rebuild instead of local toolchain. */
  image?: string;
  keepTemp?: boolean;
  skipGithub?: boolean;
  /** Directory for the temporary rebuild tree (default: $SOURCEPROOF_WORK_DIR || os.tmpdir()). */
  workRoot?: string;
}

function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function tail(s: string, n = 4000): string {
  return s.length > n ? s.slice(s.length - n) : s;
}

function run(cmd: string, args: string[], opts: SpawnSyncOptions = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 15 * 60 * 1000,
    ...opts,
  });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout: (res.stdout as string) || "",
    stderr: (res.stderr as string) || (res.error ? String(res.error.message) : ""),
  };
}

function which(bin: string): string | null {
  const probe = run("sh", ["-c", `command -v ${bin}`]);
  const p = probe.stdout.trim().split("\n")[0];
  return probe.ok && p ? p : null;
}

function firstLine(s: string): string {
  return (s || "").split("\n").find((l) => l.trim().length > 0)?.trim() || "";
}

export function parseSourceRepo(sourceRepo: string | undefined): { owner: string; repo: string } | null {
  if (!sourceRepo) return null;
  const m = /^(?:github:|https?:\/\/github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
    sourceRepo.trim(),
  );
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

async function loadArchive(source: string): Promise<Uint8Array> {
  if (/^https?:\/\//.test(source)) {
    const res = await fetch(source, { headers: { "User-Agent": "sourceproof-cli/0.1.0" } });
    if (!res.ok) throw new Error(`downloading ${source} failed: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  return new Uint8Array(fs.readFileSync(source));
}

function extractArchive(archivePath: string, destDir: string): { ok: boolean; error?: string } {
  const res = run("tar", ["-xf", archivePath, "-C", destDir]);
  if (!res.ok) {
    return { ok: false, error: tail(res.stderr || res.stdout, 500) };
  }
  return { ok: true };
}

function singleTopDir(dir: string): string | null {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.name !== "__MACOSX");
  if (entries.length !== 1) return null;
  if (!entries[0].isDirectory()) return null;
  return path.join(dir, entries[0].name);
}

function findBuiltWasm(sourceRoot: string, meta: Sep58Meta): { path?: string; candidates: string[] } {
  const relDir = path.join(sourceRoot, "target", "wasm32v1-none", "release");
  if (!fs.existsSync(relDir)) return { candidates: [] };
  const files = fs
    .readdirSync(relDir)
    .filter((f) => f.endsWith(".wasm"))
    .sort();
  const candidates = files.map((f) => path.join(relDir, f));
  // Prefer the crate named by --package=<name> in bldopt
  let pkg: string | undefined;
  for (let i = 0; i < meta.bldopt.length; i++) {
    const o = meta.bldopt[i];
    const m = /^--package(?:=(.+))?$/.exec(o);
    if (m) {
      pkg = m[1] ?? meta.bldopt[i + 1];
      break;
    }
  }
  if (pkg) {
    const want = `${pkg.replace(/-/g, "_")}.wasm`;
    const hit = candidates.find((c) => path.basename(c) === want);
    if (hit) return { path: hit, candidates };
  }
  if (candidates.length === 1) return { path: candidates[0], candidates };
  return { candidates };
}

function compareBytes(a: Uint8Array, b: Uint8Array): { identical: boolean; firstDiff: number | null } {
  if (a.length === b.length && sha256(a) === sha256(b)) return { identical: true, firstDiff: null };
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return { identical: false, firstDiff: i };
  }
  if (a.length !== b.length) return { identical: false, firstDiff: n };
  return { identical: true, firstDiff: null };
}

export async function verifyContract(opts: VerifyOptions): Promise<Receipt> {
  const net = opts.network;
  const checks: Check[] = [];
  const generatedAt = new Date().toISOString();
  const receipt: Receipt = {
    schema: "sourceproof.receipt/v1",
    tool: "sourceproof",
    tool_version: TOOL_VERSION,
    generated_at: generatedAt,
    network: net.name,
    rpc_url: net.rpcUrl,
    contract_id: opts.contractId,
    status: "metadata_missing",
    onchain_wasm_sha256: null,
    onchain_wasm_size: null,
    rebuilt_wasm_sha256: null,
    rebuilt_wasm_size: null,
    byte_identical: null,
    first_diff_offset: null,
    metadata: null,
    source: {
      uri: opts.source || null,
      archive_sha256: null,
      expected_sha256: null,
      hash_match: null,
      bytes: null,
    },
    rebuild: {
      method: "skipped",
      command: null,
      exit_code: null,
      duration_ms: null,
      environment: {
        stellar_version: null,
        rustc_version: null,
        expected_cliver: null,
        expected_rsver: null,
        environment_match: null,
      },
      stdout_tail: null,
      stderr_tail: null,
    },
    build_attestation: { repo: null, status: "skipped", detail: "not checked" },
    checks,
    receipt_sha256: "",
    execution_command: "",
  };

  const finish = (): Receipt => {
    receipt.execution_command =
      `npx sourceproof verify ${opts.contractId} --network ${net.name}` +
      (opts.source ? ` --source ${opts.source}` : "");
    const { receipt_sha256: _omit, ...body } = receipt;
    receipt.receipt_sha256 = sha256(JSON.stringify(body));
    return receipt;
  };

  // ---- 1. Fetch on-chain Wasm ------------------------------------------
  let onchain: OnChainWasm;
  try {
    onchain = await fetchContractWasm(net.rpcUrl, opts.contractId);
    receipt.onchain_wasm_sha256 = onchain.wasmHash;
    receipt.onchain_wasm_size = onchain.size;
    const selfConsistent = onchain.wasmHash === onchain.computedHash;
    checks.push({
      id: "wasm_fetch",
      title: "Fetch on-chain Wasm from Stellar RPC",
      status: selfConsistent ? "pass" : "fail",
      detail: `sha256 ${onchain.wasmHash} · ${onchain.size} bytes` + (selfConsistent ? "" : " (hash mismatch vs computed)"),
    });
    if (!selfConsistent) {
      receipt.status = "failed";
      return finish();
    }
  } catch (e) {
    checks.push({
      id: "wasm_fetch",
      title: "Fetch on-chain Wasm from Stellar RPC",
      status: "fail",
      detail: (e as Error).message,
    });
    receipt.status = "failed";
    return finish();
  }

  // ---- 2. Parse contractmetav0 (SEP-46/55/58) --------------------------
  let entries: MetaEntry[] = [];
  try {
    entries = parseWasmMeta(onchain.wasm);
  } catch (e) {
    checks.push({
      id: "sep58_metadata",
      title: "Parse SEP-58 build metadata (contractmetav0)",
      status: "fail",
      detail: `could not parse contractmetav0: ${(e as Error).message}`,
    });
    receipt.status = "failed";
    return finish();
  }
  if (entries.length === 0) {
    checks.push({
      id: "sep58_metadata",
      title: "Parse SEP-58 build metadata (contractmetav0)",
      status: "fail",
      detail: "the on-chain Wasm carries no contractmetav0 metadata section",
    });
    receipt.status = "metadata_missing";
    return finish();
  }
  const meta = summarizeMeta(entries);
  const warnings = validateSep58(meta);
  receipt.metadata = { ...meta, warnings };
  receipt.source.expected_sha256 = meta.source_sha256 ?? null;
  receipt.rebuild.environment.expected_cliver = meta.cliver ?? null;
  receipt.rebuild.environment.expected_rsver = meta.rsver ?? null;

  if (!meta.source_sha256) {
    checks.push({
      id: "sep58_metadata",
      title: "Parse SEP-58 build metadata (contractmetav0)",
      status: "fail",
      detail: `metadata present (${entries.map((e) => e.key).join(", ")}) but SEP-58 source_sha256 is missing`,
    });
    receipt.status = "metadata_missing";
    return finish();
  }
  checks.push({
    id: "sep58_metadata",
    title: "Parse SEP-58 build metadata (contractmetav0)",
    status: warnings.length ? "warn" : "pass",
    detail:
      `${entries.length} entries · rsver ${meta.rsver ?? "?"} · cliver ${meta.cliver ?? "?"}` +
      (warnings.length ? ` · warnings: ${warnings.join("; ")}` : ""),
  });

  // ---- 3. ABI / spec sanity via RPC (best-effort; no failure if unavailable)
  // (omitted on purpose: `stellar contract info` covers spec dumps; keep the
  //  verification path limited to what this tool can check itself.)

  // ---- 4. Source archive: fetch + SHA-256 ------------------------------
  const sourceRef = opts.source || meta.source_uri;
  receipt.source.uri = sourceRef ?? null;
  if (!sourceRef) {
    checks.push({
      id: "source_hash",
      title: "Fetch source archive and verify SHA-256",
      status: "fail",
      detail: "no --source given and SEP-58 source_uri is not set (content-addressed by source_sha256 only)",
    });
    receipt.status = "failed";
    return finish();
  }

  let archive: Uint8Array;
  try {
    archive = await loadArchive(sourceRef);
  } catch (e) {
    checks.push({
      id: "source_hash",
      title: "Fetch source archive and verify SHA-256",
      status: "fail",
      detail: `could not obtain source archive from ${sourceRef}: ${(e as Error).message}. ` +
        "If source_uri is not reachable yet (e.g. repository not published), pass --source <local archive>.",
    });
    receipt.status = "failed";
    return finish();
  }
  const archiveSha = sha256(archive);
  receipt.source.archive_sha256 = archiveSha;
  receipt.source.bytes = archive.length;
  const hashMatch = archiveSha === meta.source_sha256.toLowerCase();
  receipt.source.hash_match = hashMatch;
  checks.push({
    id: "source_hash",
    title: "Fetch source archive and verify SHA-256",
    status: hashMatch ? "pass" : "fail",
    detail: hashMatch
      ? `sha256 ${archiveSha} matches SEP-58 source_sha256 (${archive.length} bytes)`
      : `TAMPERED/MISMATCH: archive sha256 ${archiveSha} ≠ metadata source_sha256 ${meta.source_sha256}`,
  });
  if (!hashMatch) {
    receipt.status = "failed";
    return finish();
  }

  if (opts.noRebuild) {
    checks.push({
      id: "rebuild",
      title: "Rebuild from source in a clean directory",
      status: "skip",
      detail: "--no-rebuild: skipped (source hash verified only)",
    });
    receipt.status = "verified_source_only";
    await checkBuildAttestation(receipt, checks, meta, onchain, opts);
    return finish();
  }

  // ---- 5. Rebuild in an isolated temp dir ------------------------------
  const workRoot = opts.workRoot || process.env.SOURCEPROOF_WORK_DIR || os.tmpdir();
  fs.mkdirSync(workRoot, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(workRoot, "sourceproof-"));
  const archivePath = path.join(tmp, `source-${archiveSha.slice(0, 12)}.tar.gz`);
  fs.writeFileSync(archivePath, archive);
  const extractDir = path.join(tmp, "extract");
  fs.mkdirSync(extractDir);

  let sourceRoot: string | null = null;
  try {
    const ex = extractArchive(archivePath, extractDir);
    if (!ex.ok) {
      checks.push({ id: "rebuild", title: "Rebuild from source in a clean directory", status: "fail", detail: `archive extraction failed: ${ex.error}` });
      receipt.status = "failed";
      return finish();
    }
    sourceRoot = singleTopDir(extractDir);
    if (!sourceRoot) {
      const names = fs.readdirSync(extractDir).join(", ");
      checks.push({
        id: "rebuild",
        title: "Rebuild from source in a clean directory",
        status: "fail",
        detail: `SEP-58 requires the archive to contain exactly one top-level directory; found: ${names}`,
      });
      receipt.status = "failed";
      return finish();
    }

    // Toolchain environment
    const stellarBin = which("stellar") || process.env.STELLAR_CLI || "stellar";
    const sv = run(stellarBin, ["--version"]);
    const stellarVersion = sv.ok ? firstLine(sv.stdout + "\n" + sv.stderr) : null;
    const rv = run("rustc", ["--version"]);
    const rustcVersion = rv.ok ? firstLine(rv.stdout) : null;
    receipt.rebuild.environment.stellar_version = stellarVersion;
    receipt.rebuild.environment.rustc_version = rustcVersion;

    const expectedCli = (meta.cliver || "").split("#")[0] || null;
    const gotCli = stellarVersion ? /^stellar (\S+)/.exec(stellarVersion)?.[1] ?? null : null;
    const gotRust = rustcVersion ? /^rustc (\S+)/.exec(rustcVersion)?.[1] ?? null : null;
    const cliOk = expectedCli && gotCli ? expectedCli === gotCli : null;
    const rustOk = meta.rsver && gotRust ? meta.rsver === gotRust : null;

    // Container mode (docker + bldimg) unless unavailable/disabled
    const dockerBin = opts.image || meta.bldimg ? which("docker") : null;
    const useContainer = !!opts.image || (!!meta.bldimg && !!dockerBin);
    let cmd: string[];
    let method: "container" | "local-toolchain";
    const buildArgs = [...buildCommandFromMeta(meta), ...metaReplayArgs(meta)];

    if (useContainer) {
      const image = opts.image || (meta.bldimg as string);
      let toolchain = "";
      const tc = run(dockerBin || "docker", ["run", "--rm", "--entrypoint", "rustup", image, "default"]);
      if (tc.ok) toolchain = tc.stdout.trim().split(" ")[0];
      cmd = ["docker", "run", "--rm", "-v", `${sourceRoot}:/source`, "-w", "/source"];
      if (toolchain) cmd.push("-e", `RUSTUP_TOOLCHAIN=${toolchain}`);
      cmd.push(image, ...buildArgs);
      method = "container";
      receipt.rebuild.environment.environment_match = true;
    } else {
      if (opts.image) {
        checks.push({ id: "rebuild", title: "Rebuild from source in a clean directory", status: "fail", detail: `--image ${opts.image} requested but docker is not available` });
        receipt.status = "failed";
        return finish();
      }
      cmd = [stellarBin, ...buildArgs];
      method = "local-toolchain";
      receipt.rebuild.environment.environment_match = cliOk === true && rustOk === true;
    }

    receipt.rebuild.method = method;
    receipt.rebuild.command = cmd;

    const t0 = Date.now();
    const build = run(cmd[0], cmd.slice(1), { cwd: sourceRoot, env: { ...process.env, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "1" } });
    receipt.rebuild.duration_ms = Date.now() - t0;
    receipt.rebuild.exit_code = build.status;
    receipt.rebuild.stdout_tail = tail(build.stdout);
    receipt.rebuild.stderr_tail = tail(build.stderr);

    if (method === "local-toolchain" && !(cliOk && rustOk)) {
      checks.push({
        id: "toolchain_environment",
        title: "Local toolchain matches recorded rsver / cliver",
        status: "warn",
        detail: `local: rustc ${gotRust ?? "?"} / stellar ${gotCli ?? "?"}; recorded: rsver ${meta.rsver ?? "?"} / cliver ${expectedCli ?? "?"}. ` +
          "A rebuild with a different toolchain may not produce identical bytes (run with --image <bldimg> and docker for the pinned environment).",
      });
    } else if (method === "local-toolchain") {
      checks.push({
        id: "toolchain_environment",
        title: "Local toolchain matches recorded rsver / cliver",
        status: "pass",
        detail: `rustc ${gotRust} = rsver ${meta.rsver}; stellar ${gotCli} = cliver ${expectedCli}`,
      });
    } else {
      checks.push({
        id: "toolchain_environment",
        title: "Container build with recorded bldimg",
        status: "pass",
        detail: `image ${opts.image || meta.bldimg}`,
      });
    }

    if (!build.ok) {
      checks.push({
        id: "rebuild",
        title: "Rebuild from source in a clean directory",
        status: "fail",
        detail: `build exited with ${build.status}: ${tail(build.stderr || build.stdout, 600)}`,
      });
      receipt.status = "failed";
      return finish();
    }

    const found = findBuiltWasm(sourceRoot, meta);
    if (!found.path) {
      checks.push({
        id: "rebuild",
        title: "Rebuild from source in a clean directory",
        status: "fail",
        detail: `build exited 0 but no matching Wasm was found under target/wasm32v1-none/release (candidates: ${found.candidates.map((c) => path.basename(c)).join(", ") || "none"})`,
      });
      receipt.status = "failed";
      return finish();
    }
    const rebuilt = new Uint8Array(fs.readFileSync(found.path));
    const rebuiltSha = sha256(rebuilt);
    receipt.rebuilt_wasm_sha256 = rebuiltSha;
    receipt.rebuilt_wasm_size = rebuilt.length;
    const cmp = compareBytes(onchain.wasm, rebuilt);
    receipt.byte_identical = cmp.identical;
    receipt.first_diff_offset = cmp.firstDiff;

    checks.push({
      id: "rebuild",
      title: "Rebuild from source in a clean directory",
      status: "pass",
      detail: `${method} · exit 0 · ${receipt.rebuild.duration_ms} ms · ${path.basename(found.path)} (${rebuilt.length} bytes)`,
    });
    checks.push({
      id: "byte_compare",
      title: "Byte-for-byte comparison: rebuilt Wasm == on-chain Wasm",
      status: cmp.identical ? "pass" : "fail",
      detail: cmp.identical
        ? `sha256 ${rebuiltSha} identical (${rebuilt.length} bytes)`
        : `MISMATCH: on-chain ${onchain.wasmHash} (${onchain.wasm.length} B) vs rebuilt ${rebuiltSha} (${rebuilt.length} B); first differing byte at offset ${cmp.firstDiff}`,
    });

    receipt.status = cmp.identical ? "verified" : "failed";

    // ---- 6. Optional SEP-55 build attestation -------------------------
    await checkBuildAttestation(receipt, checks, meta, onchain, opts);
    return finish();
  } finally {
    if (!opts.keepTemp) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    } else {
      // keep the temp dir path visible for inspection
      receipt.checks.push({
        id: "temp_dir",
        title: "Kept working directory",
        status: "info",
        detail: tmp,
      });
    }
  }
}

async function checkBuildAttestation(
  receipt: Receipt,
  checks: Check[],
  meta: Sep58Meta,
  onchain: OnChainWasm,
  opts: VerifyOptions,
): Promise<void> {
  const repo = parseSourceRepo(meta.source_repo);
  receipt.build_attestation.repo = meta.source_repo ?? null;
  if (opts.skipGithub) {
    receipt.build_attestation = { repo: meta.source_repo ?? null, status: "skipped", detail: "--skip-github" };
    checks.push({ id: "build_attestation", title: "SEP-55 GitHub build attestation", status: "skip", detail: "--skip-github" });
    return;
  }
  if (!repo) {
    receipt.build_attestation = {
      repo: meta.source_repo ?? null,
      status: "skipped",
      detail: "no github source_repo in metadata; nothing to check against GitHub attestations",
    };
    checks.push({ id: "build_attestation", title: "SEP-55 GitHub build attestation", status: "skip", detail: receipt.build_attestation.detail });
    return;
  }

  // 1) Signature verification with `gh attestation verify` (official verifier).
  const gh = which("gh");
  let ghDetail = "";
  if (gh) {
    const tmpFile = path.join(os.tmpdir(), `sourceproof-onchain-${onchain.wasmHash.slice(0, 12)}.wasm`);
    fs.writeFileSync(tmpFile, onchain.wasm);
    const res = run(gh, ["attestation", "verify", tmpFile, "--repo", `${repo.owner}/${repo.repo}`]);
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      /* ignore */
    }
    if (res.ok) {
      receipt.build_attestation = {
        repo: meta.source_repo ?? null,
        status: "verified",
        detail: `gh attestation verify: signature verified against ${repo.owner}/${repo.repo} for sha256:${onchain.wasmHash}`,
      };
      checks.push({ id: "build_attestation", title: "SEP-55 GitHub build attestation", status: "pass", detail: receipt.build_attestation.detail });
      return;
    }
    ghDetail = tail((res.stdout + "\n" + res.stderr).trim(), 400);
  }

  // 2) Fallback: is a statement present at all? (GitHub REST, unauthenticated)
  let restDetail = "";
  try {
    const url = `https://api.github.com/repos/${repo.owner}/${repo.repo}/attestations/sha256:${onchain.wasmHash}`;
    const res = await fetch(url, { headers: { "User-Agent": "sourceproof-cli/0.1.0", Accept: "application/vnd.github+json" } });
    if (res.status === 200) {
      const body = (await res.json()) as { attestations?: unknown[] };
      if (body.attestations && body.attestations.length > 0) {
        receipt.build_attestation = {
          repo: meta.source_repo ?? null,
          status: gh ? "failed" : "unavailable",
          detail: gh
            ? `GitHub reports ${body.attestations.length} attestation(s) for sha256:${onchain.wasmHash} but ` +
              `gh attestation verify did not accept one: ${ghDetail}`
            : `GitHub reports ${body.attestations.length} attestation(s); install the GitHub CLI (gh) to verify the signature — NOT verified here`,
        };
      } else {
        receipt.build_attestation = {
          repo: meta.source_repo ?? null,
          status: "not_found",
          detail: `no GitHub build attestation published for sha256:${onchain.wasmHash} (SEP-55 is optional when a rebuild passes)`,
        };
      }
    } else if (res.status === 404) {
      // GitHub answers "not found" from the attestations endpoint when the
      // repository exists but has no attestation for this subject; tell the
      // two apart (public repo with no attestation vs. repo not reachable).
      let repoReachable = false;
      try {
        const rr = await fetch(`https://api.github.com/repos/${repo.owner}/${repo.repo}`, {
          headers: { "User-Agent": "sourceproof-cli/0.1.0", Accept: "application/vnd.github+json" },
        });
        repoReachable = rr.status === 200;
      } catch {
        repoReachable = false;
      }
      receipt.build_attestation = repoReachable
        ? {
            repo: meta.source_repo ?? null,
            status: "not_found",
            detail: `repository ${repo.owner}/${repo.repo} is public; no SEP-55 GitHub build attestation is published for sha256:${onchain.wasmHash}. SEP-55 is optional when a rebuild passes.`,
          }
        : {
            repo: meta.source_repo ?? null,
            status: "unavailable",
            detail: `repository ${repo.owner}/${repo.repo} is not publicly reachable (HTTP 404)`,
          };
    } else {
      restDetail = `GitHub REST HTTP ${res.status}`;
      receipt.build_attestation = { repo: meta.source_repo ?? null, status: "unavailable", detail: restDetail };
    }
  } catch (e) {
    receipt.build_attestation = {
      repo: meta.source_repo ?? null,
      status: "unavailable",
      detail: `GitHub API unreachable: ${(e as Error).message}`,
    };
  }
  if (gh && !ghDetail) ghDetail = "gh attestation verify failed";
  checks.push({
    id: "build_attestation",
    title: "SEP-55 GitHub build attestation",
    status: receipt.build_attestation.status === "not_found" ? "info" : receipt.build_attestation.status === "verified" ? "pass" : "warn",
    detail: receipt.build_attestation.detail,
  });
}

// ---- human-readable rendering ---------------------------------------------

const ICON: Record<CheckStatus, string> = { pass: "✅", fail: "❌", warn: "⚠️ ", skip: "⏭️ ", info: "ℹ️ " };

export function formatReceipt(r: Receipt): string {
  const lines: string[] = [];
  lines.push("SourceProof — reproducible source verification receipt");
  lines.push("========================================================");
  lines.push(`contract : ${r.contract_id}`);
  lines.push(`network  : ${r.network} (${r.rpc_url})`);
  lines.push(`on-chain : sha256 ${r.onchain_wasm_sha256 ?? "?"} · ${r.onchain_wasm_size ?? "?"} bytes`);
  if (r.rebuilt_wasm_sha256) {
    lines.push(`rebuilt  : sha256 ${r.rebuilt_wasm_sha256} · ${r.rebuilt_wasm_size} bytes`);
  }
  lines.push(`status   : ${r.status.toUpperCase()}`);
  lines.push("");
  for (const c of r.checks) {
    lines.push(`${ICON[c.status]} ${c.id}: ${c.detail}`);
  }
  if (r.metadata) {
    const m = r.metadata;
    lines.push("");
    lines.push("SEP-58 metadata (contractmetav0):");
    lines.push(`  rsver        : ${m.rsver ?? "-"}`);
    lines.push(`  rssdkver     : ${m.rssdkver ?? "-"}`);
    lines.push(`  cliver       : ${m.cliver ?? "-"}`);
    lines.push(`  bldimg       : ${m.bldimg ?? "-"}`);
    lines.push(`  bldopt       : ${m.bldopt.length ? m.bldopt.join(" ") : "-"}`);
    if (m.bldarg.length) lines.push(`  bldarg       : ${m.bldarg.join(" ")}`);
    lines.push(`  source_sha256: ${m.source_sha256 ?? "-"}`);
    lines.push(`  source_uri   : ${m.source_uri ?? "-"}`);
    if (m.source_repo) lines.push(`  source_repo  : ${m.source_repo}`);
  }
  lines.push("");
  lines.push(`receipt sha256: ${r.receipt_sha256}`);
  lines.push(`re-check with : ${r.execution_command}`);
  return lines.join("\n");
}
