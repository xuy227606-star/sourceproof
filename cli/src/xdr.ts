// Minimal Stellar XDR / StrKey / ScVal codec — zero dependencies.
//
// Just enough of the XDR grammar to
//   * build LedgerKey values for `getLedgerEntries` (contract instance, contract code),
//   * decode the LedgerEntryData the RPC returns (contract instance → Wasm hash,
//     contract code → Wasm bytes),
//   * decode ScVal (contract return values, storage values),
//   * build a minimal `simulateTransaction` envelope for read-only contract calls.
//
// It is intentionally small: only the variants SourceProof actually needs are
// implemented, and unknown variants raise a descriptive error instead of
// mis-parsing.

const te = new TextEncoder();
const td = new TextDecoder();

export function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length % 2 !== 0) throw new Error("odd-length hex string");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) {
    const b = parseInt(h.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(b)) throw new Error(`invalid hex at byte ${i}`);
    out[i] = b;
  }
  return out;
}

export function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

export function bytesToBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function pad4(n: number): number {
  return (4 - (n % 4)) % 4;
}

/** XDR writer (big-endian, 4-byte aligned). */
export class Writer {
  private chunks: Uint8Array[] = [];
  private length = 0;

  private push(b: Uint8Array) {
    this.chunks.push(b);
    this.length += b.length;
  }
  u32(n: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n >>> 0, false);
    this.push(b);
    return this;
  }
  i32(n: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, n | 0, false);
    this.push(b);
    return this;
  }
  u64(n: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, n), false);
    this.push(b);
    return this;
  }
  i64(n: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, BigInt.asIntN(64, n), false);
    this.push(b);
    return this;
  }
  fixed(b: Uint8Array): this {
    this.push(b);
    return this;
  }
  /** XDR variable-length opaque / string. */
  opaque(b: Uint8Array): this {
    if (b.length > 0xffffffff) throw new Error("opaque too long");
    this.u32(b.length);
    this.push(b);
    const p = pad4(b.length);
    if (p) this.push(new Uint8Array(p));
    return this;
  }
  str(s: string): this {
    return this.opaque(te.encode(s));
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}

/** XDR reader (big-endian, 4-byte aligned). */
export class Reader {
  readonly data: Uint8Array;
  private view: DataView;
  private off = 0;
  constructor(data: Uint8Array) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  get offset(): number {
    return this.off;
  }
  get remaining(): number {
    return this.data.length - this.off;
  }
  private need(n: number) {
    if (this.off + n > this.data.length) throw new Error("XDR: unexpected end of input");
  }
  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.off, false);
    this.off += 4;
    return v;
  }
  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.off, false);
    this.off += 4;
    return v;
  }
  u64(): bigint {
    this.need(8);
    const v = this.view.getBigUint64(this.off, false);
    this.off += 8;
    return v;
  }
  i64(): bigint {
    this.need(8);
    const v = this.view.getBigInt64(this.off, false);
    this.off += 8;
    return v;
  }
  fixed(n: number): Uint8Array {
    this.need(n);
    const b = this.data.slice(this.off, this.off + n);
    this.off += n;
    return b;
  }
  opaque(): Uint8Array {
    const n = this.u32();
    const b = this.fixed(n);
    this.off += pad4(n);
    return b;
  }
  str(): string {
    return td.decode(this.opaque());
  }
  skip(n: number): void {
    this.need(n);
    this.off += n;
  }
}

// ---------------------------------------------------------------------------
// StrKey (base32 + CRC16-XModem, Stellar flavour)
// ---------------------------------------------------------------------------

const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = B32_ALPHABET.indexOf(clean[i]);
    if (idx < 0) throw new Error(`invalid base32 character '${clean[i]}'`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function crc16Xmodem(data: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let j = 0; j < 8; j++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

export const STRKEY_ACCOUNT = 6 << 3; // G...
export const STRKEY_CONTRACT = 2 << 3; // C...
export const STRKEY_MUXED = 12 << 3; // M...

export function encodeStrKey(version: number, payload: Uint8Array): string {
  const body = new Uint8Array(1 + payload.length);
  body[0] = version;
  body.set(payload, 1);
  const crc = crc16Xmodem(body);
  const full = new Uint8Array(body.length + 2);
  full.set(body);
  full[body.length] = crc & 0xff;
  full[body.length + 1] = (crc >> 8) & 0xff;
  return base32Encode(full);
}

export function decodeStrKey(s: string): { version: number; payload: Uint8Array } {
  const raw = base32Decode(s.trim());
  if (raw.length < 3) throw new Error("strkey too short");
  const body = raw.slice(0, raw.length - 2);
  const crc = raw[raw.length - 2] | (raw[raw.length - 1] << 8);
  if (crc16Xmodem(body) !== crc) throw new Error("strkey checksum mismatch");
  return { version: body[0], payload: body.slice(1) };
}

export function isContractId(s: string): boolean {
  try {
    return decodeStrKey(s).version === STRKEY_CONTRACT;
  } catch {
    return false;
  }
}

export function contractIdToHash(cid: string): Uint8Array {
  const { version, payload } = decodeStrKey(cid);
  if (version !== STRKEY_CONTRACT) throw new Error(`not a contract id (C...): ${cid}`);
  if (payload.length !== 32) throw new Error("contract id payload must be 32 bytes");
  return payload;
}

export function accountIdToHash(addr: string): Uint8Array {
  const { version, payload } = decodeStrKey(addr);
  if (version !== STRKEY_ACCOUNT) throw new Error(`not an account id (G...): ${addr}`);
  if (payload.length !== 32) throw new Error("account id payload must be 32 bytes");
  return payload;
}

export function hashToContractId(hash: Uint8Array): string {
  return encodeStrKey(STRKEY_CONTRACT, hash);
}

export function hashToAccountId(hash: Uint8Array): string {
  return encodeStrKey(STRKEY_ACCOUNT, hash);
}

// ---------------------------------------------------------------------------
// ScVal
// ---------------------------------------------------------------------------

export type ScVal =
  | { t: "bool"; v: boolean }
  | { t: "void" }
  | { t: "error" }
  | { t: "u32"; v: number }
  | { t: "i32"; v: number }
  | { t: "u64"; v: bigint }
  | { t: "i64"; v: bigint }
  | { t: "timepoint"; v: bigint }
  | { t: "duration"; v: bigint }
  | { t: "u128"; v: bigint }
  | { t: "i128"; v: bigint }
  | { t: "bytes"; v: Uint8Array }
  | { t: "string"; v: string }
  | { t: "symbol"; v: string }
  | { t: "vec"; v: ScVal[] }
  | { t: "map"; v: Array<[ScVal, ScVal]> }
  | { t: "address"; v: string }
  | { t: "contract_instance"; v: { wasmHash?: string; hasStorage: boolean } }
  | { t: "ledger_key_contract_instance" }
  | { t: "other"; code: number };

function decodeScAddress(r: Reader): string {
  const sw = r.u32();
  if (sw === 0) {
    const pubType = r.u32();
    if (pubType !== 0) throw new Error("unsupported PublicKey type");
    return hashToAccountId(r.fixed(32));
  }
  if (sw === 1) return hashToContractId(r.fixed(32));
  throw new Error(`unsupported ScAddress discriminant ${sw}`);
}

function decodeScMap(r: Reader): Array<[ScVal, ScVal]> {
  const n = r.u32();
  const out: Array<[ScVal, ScVal]> = [];
  for (let i = 0; i < n; i++) {
    const k = decodeScVal(r);
    const v = decodeScVal(r);
    out.push([k, v]);
  }
  return out;
}

function decodeContractInstance(r: Reader): { wasmHash?: string; hasStorage: boolean } {
  const ex = r.u32();
  let wasmHash: string | undefined;
  if (ex === 0) {
    wasmHash = bytesToHex(r.fixed(32));
  } else if (ex === 1) {
    // StellarAsset executable carries no payload
  } else if (ex === 2) {
    // ExternalRef (Protocol 28+): Address + hash. Skip best-effort.
    const addrSw = r.u32();
    if (addrSw === 1) r.skip(32);
    else if (addrSw === 0) r.skip(4 + 32);
    else throw new Error("unsupported ExternalRef executable");
    r.skip(32);
  } else {
    throw new Error(`unsupported ContractExecutable discriminant ${ex}`);
  }
  const hasStorage = r.u32() !== 0;
  if (hasStorage) decodeScMap(r);
  return { wasmHash, hasStorage };
}

export function decodeScVal(r: Reader): ScVal {
  const code = r.u32();
  switch (code) {
    case 0:
      return { t: "bool", v: r.u32() !== 0 };
    case 1:
      return { t: "void" };
    case 2: {
      // ScError: type + code
      r.u32();
      const c = r.u32();
      if (c === 0) r.str();
      return { t: "error" };
    }
    case 3:
      return { t: "u32", v: r.u32() };
    case 4:
      return { t: "i32", v: r.i32() };
    case 5:
      return { t: "u64", v: r.u64() };
    case 6:
      return { t: "i64", v: r.i64() };
    case 7:
      return { t: "timepoint", v: r.u64() };
    case 8:
      return { t: "duration", v: r.u64() };
    case 9: {
      const hi = r.u64();
      const lo = r.u64();
      return { t: "u128", v: (hi << 64n) | lo };
    }
    case 10: {
      const hi = r.i64();
      const lo = r.u64();
      return { t: "i128", v: (hi << 64n) | lo };
    }
    case 13:
      return { t: "bytes", v: r.opaque() };
    case 14:
      return { t: "string", v: r.str() };
    case 15:
      return { t: "symbol", v: r.str() };
    case 16: {
      // ScVal::Vec carries Option<Vec<ScVal>>
      const present = r.u32();
      if (present === 0) return { t: "vec", v: [] };
      const n = r.u32();
      const out: ScVal[] = [];
      for (let i = 0; i < n; i++) out.push(decodeScVal(r));
      return { t: "vec", v: out };
    }
    case 17: {
      // ScVal::Map carries Option<ScMap>
      const present = r.u32();
      if (present === 0) return { t: "map", v: [] };
      return { t: "map", v: decodeScMap(r) };
    }
    case 18:
      return { t: "address", v: decodeScAddress(r) };
    case 19:
      return { t: "contract_instance", v: decodeContractInstance(r) };
    case 20:
      return { t: "ledger_key_contract_instance" };
    default:
      throw new Error(`unsupported ScVal discriminant ${code}`);
  }
}

/** Convert an ScVal to plain JSON-friendly values (BigInt → string, bytes → hex). */
export function scValToJs(v: ScVal): unknown {
  switch (v.t) {
    case "bool":
    case "u32":
    case "i32":
    case "string":
    case "symbol":
      return v.v;
    case "u64":
    case "i64":
    case "timepoint":
    case "duration":
    case "u128":
    case "i128":
      return v.v.toString();
    case "bytes":
      return bytesToHex(v.v);
    case "vec":
      return v.v.map(scValToJs);
    case "map": {
      const allKeysSimple = v.v.every(([k]) => k.t === "symbol" || k.t === "string");
      if (allKeysSimple) {
        const o: Record<string, unknown> = {};
        for (const [k, val] of v.v) {
          const key = (k as { v: string }).v;
          o[key] = scValToJs(val);
        }
        return o;
      }
      return v.v.map(([k, val]) => [scValToJs(k), scValToJs(val)]);
    }
    case "address":
      return v.v;
    case "contract_instance":
      return v.v;
    default:
      return null;
  }
}

/** Encode the handful of ScVal shapes a read-only call needs. */
export function encodeScVal(w: Writer, v: ScVal): void {
  switch (v.t) {
    case "void":
      w.u32(1);
      break;
    case "bool":
      w.u32(0).u32(v.v ? 1 : 0);
      break;
    case "u32":
      w.u32(3).u32(v.v);
      break;
    case "i32":
      w.u32(4).i32(v.v);
      break;
    case "u64":
      w.u32(5).u64(v.v);
      break;
    case "i64":
      w.u32(6).i64(v.v);
      break;
    case "bytes":
      w.u32(13).opaque(v.v);
      break;
    case "string":
      w.u32(14).str(v.v);
      break;
    case "symbol":
      w.u32(15).str(v.v);
      break;
    case "vec":
      w.u32(16).u32(v.v.length);
      for (const item of v.v) encodeScVal(w, item);
      break;
    case "address": {
      w.u32(18);
      const h = contractIdToHash(v.v);
      w.u32(1).fixed(h);
      break;
    }
    default:
      throw new Error(`encodeScVal: unsupported variant '${v.t}'`);
  }
}

export const scvVoid = (): ScVal => ({ t: "void" });
export const scvU32 = (n: number): ScVal => ({ t: "u32", v: n });
export const scvString = (s: string): ScVal => ({ t: "string", v: s });
export const scvAddressContract = (cid: string): ScVal => ({ t: "address", v: cid });

// ---------------------------------------------------------------------------
// Ledger keys & entries
// ---------------------------------------------------------------------------

/** LedgerKey::ContractData(contract=contract_id, key=SCV_LEDGER_KEY_CONTRACT_INSTANCE, durability=PERSISTENT) */
export function ledgerKeyContractInstance(contractId: string): Uint8Array {
  const w = new Writer();
  w.u32(6); // LedgerEntryType::ContractData
  w.u32(1).fixed(contractIdToHash(contractId)); // ScAddress::Contract
  w.u32(20); // ScVal::LedgerKeyContractInstance
  w.u32(1); // ContractDataDurability::Persistent
  return w.bytes();
}

/** LedgerKey::ContractCode(hash) */
export function ledgerKeyContractCode(wasmHashHex: string): Uint8Array {
  const w = new Writer();
  w.u32(7); // LedgerEntryType::ContractCode
  w.fixed(hexToBytes(wasmHashHex));
  return w.bytes();
}

/**
 * Parse the `xdr` field returned by getLedgerEntries for a contract-instance key.
 * Returns the Wasm hash the contract executes (if it executes Wasm).
 */
export function parseContractInstanceEntry(entryXdr: Uint8Array): { wasmHash?: string; hasStorage: boolean } {
  const r = new Reader(entryXdr);
  const type = r.u32();
  if (type !== 6) throw new Error(`expected ContractData ledger entry (6), got ${type}`);
  r.u32(); // ContractDataEntry.ext (ExtensionPoint V0)
  decodeScAddress(r);
  decodeScVal(r); // key
  r.u32(); // durability
  const val = decodeScVal(r);
  if (val.t !== "contract_instance") throw new Error("contract data entry is not a ContractInstance");
  return val.v;
}

/**
 * Parse the `xdr` field returned by getLedgerEntries for a contract-code key.
 */
export function parseContractCodeEntry(entryXdr: Uint8Array): { wasmHash: string; code: Uint8Array } {
  const r = new Reader(entryXdr);
  const type = r.u32();
  if (type !== 7) throw new Error(`expected ContractCode ledger entry (7), got ${type}`);
  const ext = r.i32();
  if (ext === 1) {
    // ContractCodeEntryV1 { ext: ExtensionPoint, cost_inputs: ContractCodeCostInputs }
    r.u32(); // ExtensionPoint (V0)
    r.skip(4 * 11); // ContractCodeCostInputs: 11 × uint32
  } else if (ext !== 0) {
    throw new Error(`unsupported ContractCodeEntryExt discriminant ${ext}`);
  }
  const hash = r.fixed(32);
  const code = r.opaque();
  return { wasmHash: bytesToHex(hash), code };
}

/**
 * Build a base64 `TransactionEnvelope` for `simulateTransaction`, invoking
 * `fnName(args)` on `contractId` from a dummy source account. Simulation does
 * not submit anything and needs no signature or secret.
 */
export function buildSimulateEnvelope(contractId: string, fnName: string, args: ScVal[]): string {
  const w = new Writer();
  w.u32(2); // EnvelopeType::TxV1 (ENVELOPE_TYPE_TX)
  // Transaction
  w.u32(0).fixed(new Uint8Array(32).fill(1)); // MuxedAccount ed25519 (dummy)
  w.u32(0); // fee
  w.i64(0n); // seq_num
  w.u32(0); // Preconditions::None
  w.u32(0); // Memo::None
  w.u32(1); // one operation
  w.u32(0); // Operation.source_account: absent (option = 0)
  w.u32(24); // OperationType::InvokeHostFunction
  w.u32(0); // HostFunctionType::InvokeContract
  w.u32(1).fixed(contractIdToHash(contractId)); // contract_address
  w.str(fnName); // function_name (SCSymbol = string)
  w.u32(args.length);
  for (const a of args) encodeScVal(w, a);
  w.u32(0); // auth entries
  w.u32(0); // TransactionExt V0
  w.u32(0); // signatures
  return bytesToBase64(w.bytes());
}
