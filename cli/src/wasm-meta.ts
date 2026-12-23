// WebAssembly custom-section reader for Soroban `contractmetav0` (SEP-46) and
// the SEP-58 build-reproducibility vocabulary embedded in it.
//
// This is an independent implementation (no stellar-cli needed): it walks the
// Wasm section table itself, finds the `contractmetav0` custom section, and
// decodes the XDR `SCMetaEntry` stream:
//
//     union SCMetaEntry switch (SCMetaKind kind) { case SC_META_V0: SCMetaV0 v0; };
//     SCMetaV0 { string key; string val; };
//
// See SEP-46 (contract meta), SEP-55 (build attestations) and SEP-58
// (reproducible-build vocabulary).

export interface MetaEntry {
  key: string;
  val: string;
}

export interface Sep58Meta {
  entries: MetaEntry[];
  /** Rust compiler version, e.g. "1.100.1" (auto-recorded by stellar-cli). */
  rsver?: string;
  /** Soroban SDK version + commit, e.g. "30.1.0#1a4c2e...". */
  rssdkver?: string;
  /** Stellar CLI version + commit that produced the Wasm. */
  cliver?: string;
  /** SEP-58 `bldimg`: digest-pinned build image. */
  bldimg?: string;
  /** SEP-58 `bldopt`: build flags (order preserved). */
  bldopt: string[];
  /** SEP-58 `bldarg`: leading build arguments (order preserved). */
  bldarg: string[];
  /** SEP-58 `source_sha256`: SHA-256 of the source archive. */
  source_sha256?: string;
  /** SEP-58 `source_uri`: where the exact source archive can be fetched. */
  source_uri?: string;
  /** Pre-v0.4 source identifier, kept for SEP-55 links, e.g. "github:owner/repo". */
  source_repo?: string;
  /** Every key/value pair in the order it appears in the Wasm. */
}

export const AUTO_META_KEYS = new Set(["rsver", "rssdkver", "cliver"]);

function readU32Leb(b: Uint8Array, p: number): [number, number] {
  let result = 0;
  let shift = 0;
  while (true) {
    if (p >= b.length) throw new Error("wasm: truncated LEB128");
    const byte = b[p++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 35) throw new Error("wasm: LEB128 too long");
  }
  return [result >>> 0, p];
}

/** Return the raw bytes of every `contractmetav0` custom section (concatenated). */
export function extractContractMetaBytes(wasm: Uint8Array): Uint8Array {
  if (wasm.length < 8) throw new Error("wasm: file too short");
  if (!(wasm[0] === 0x00 && wasm[1] === 0x61 && wasm[2] === 0x73 && wasm[3] === 0x6d)) {
    throw new Error("wasm: bad magic number");
  }
  let p = 8; // skip magic + version
  const parts: Uint8Array[] = [];
  const td = new TextDecoder();
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, np] = readU32Leb(wasm, p);
    p = np;
    const end = p + size;
    if (end > wasm.length) throw new Error("wasm: section exceeds file size");
    if (id === 0) {
      const [nameLen, np2] = readU32Leb(wasm, p);
      const name = td.decode(wasm.slice(np2, np2 + nameLen));
      const dataStart = np2 + nameLen;
      if (name === "contractmetav0") parts.push(wasm.slice(dataStart, end));
    }
    p = end;
  }
  let total = 0;
  for (const x of parts) total += x.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}

/** Decode the XDR `SCMetaEntry` stream stored in `contractmetav0`. */
export function parseMetaXdr(meta: Uint8Array): MetaEntry[] {
  const entries: MetaEntry[] = [];
  const dv = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
  const td = new TextDecoder();
  let p = 0;
  const need = (n: number) => {
    if (p + n > meta.length) throw new Error("meta: truncated XDR entry");
  };
  const readString = (): string => {
    need(4);
    const len = dv.getUint32(p, false);
    p += 4;
    need(len);
    const s = td.decode(meta.slice(p, p + len));
    p += len;
    p += (4 - (len % 4)) % 4;
    return s;
  };
  while (p < meta.length) {
    need(4);
    const kind = dv.getUint32(p, false);
    p += 4;
    if (kind !== 0) throw new Error(`meta: unsupported SCMetaEntry kind ${kind}`);
    const key = readString();
    const val = readString();
    entries.push({ key, val });
  }
  return entries;
}

export function parseWasmMeta(wasm: Uint8Array): MetaEntry[] {
  return parseMetaXdr(extractContractMetaBytes(wasm));
}

/** Group the flat `contractmetav0` entry list into the SEP-58 vocabulary. */
export function summarizeMeta(entries: MetaEntry[]): Sep58Meta {
  const m: Sep58Meta = { entries, bldopt: [], bldarg: [] };
  for (const { key, val } of entries) {
    switch (key) {
      case "rsver":
        m.rsver = val;
        break;
      case "rssdkver":
        m.rssdkver = val;
        break;
      case "cliver":
        m.cliver = val;
        break;
      case "bldimg":
        m.bldimg = val;
        break;
      case "bldopt":
        m.bldopt.push(val);
        break;
      case "bldarg":
        m.bldarg.push(val);
        break;
      case "source_sha256":
        m.source_sha256 = val.toLowerCase();
        break;
      case "source_uri":
        m.source_uri = val;
        break;
      case "source_repo":
        m.source_repo = val;
        break;
      default:
        break;
    }
  }
  return m;
}

/** Standard SEP-58 field validation (non-fatal warnings for the report). */
export function validateSep58(m: Sep58Meta): string[] {
  const warnings: string[] = [];
  const isSha256 = (s: string | undefined) => !!s && /^[0-9a-f]{64}$/.test(s);
  if (!m.source_sha256) warnings.push("SEP-58 source_sha256 is missing");
  else if (!isSha256(m.source_sha256)) warnings.push("SEP-58 source_sha256 is not a lowercase hex SHA-256");
  if (!m.bldimg) {
    warnings.push("SEP-58 bldimg is not recorded; rebuild relies on matching the local toolchain to rsver/cliver");
  } else if (!/^(?:localhost(?::\d+)?|[^\s@/]*[.:][^\s@/]*)\/[^\s@]+@sha256:[0-9a-f]{64}$/.test(m.bldimg)) {
    warnings.push("SEP-58 bldimg is not digest-pinned (expected registry/repo@sha256:<64 hex>)");
  }
  for (const opt of m.bldopt) {
    if (!/^--[A-Za-z][A-Za-z0-9_-]*(=.+)?$/.test(opt)) {
      warnings.push(`SEP-58 bldopt entry does not look like a single --flag[=value]: ${opt}`);
    }
  }
  if (!m.bldopt.includes("--locked")) {
    warnings.push("SEP-58 bldopt has no --locked; dependency resolution could drift between rebuilds");
  }
  if (m.source_sha256 && m.bldopt.length === 0 && m.bldarg.length === 0) {
    warnings.push("SEP-58 has no bldopt/bldarg entries; assuming `stellar contract build`");
  }
  return warnings;
}

/** The build command implied by `bldarg` (default `contract build`) + `bldopt`. */
export function buildCommandFromMeta(m: Sep58Meta): string[] {
  const leading = m.bldarg.length > 0 ? m.bldarg : ["contract", "build"];
  return [...leading, ...m.bldopt];
}

/**
 * Arguments to pass back through `--meta` so the rebuilt `contractmetav0`
 * section is byte-identical to the original (everything except the three
 * values stellar-cli records on its own: rsver, rssdkver, cliver).
 */
export function metaReplayArgs(m: Sep58Meta): string[] {
  const out: string[] = [];
  for (const { key, val } of m.entries) {
    if (AUTO_META_KEYS.has(key)) continue;
    out.push("--meta", `${key}=${val}`);
  }
  return out;
}
