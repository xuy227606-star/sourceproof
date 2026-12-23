// Browser-side Stellar RPC reader for the SourceProof explorer.
// Zero dependencies, no tracking. Speaks the same minimal XDR as the CLI:
//   * getLedgerEntries  → contract instance → Wasm hash → contract code bytes
//   * simulateTransaction → read-only calls: stats(), list_recent(), get_latest(), get_history()
//   * contractmetav0     → SEP-46/55/58 metadata parsed straight from the Wasm custom section

const te = new TextEncoder();
const td = new TextDecoder();

export function hexToBytes(hex) {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export function bytesToHex(b) {
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}
function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

class Writer {
  constructor() { this.a = []; }
  u32(n) { this.a.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255); return this; }
  fixed(b) { for (let i = 0; i < b.length; i++) this.a.push(b[i]); return this; }
  opaque(b) { this.u32(b.length); for (let i = 0; i < b.length; i++) this.a.push(b[i]); for (let p = (4 - (b.length % 4)) % 4; p > 0; p--) this.a.push(0); return this; }
  str(s) { return this.opaque(te.encode(s)); }
  bytes() { return new Uint8Array(this.a); }
}

class Reader {
  constructor(data) { this.d = data; this.v = new DataView(data.buffer, data.byteOffset, data.byteLength); this.o = 0; }
  get remaining() { return this.d.length - this.o; }
  u32() { const x = this.v.getUint32(this.o, false); this.o += 4; return x; }
  i32() { const x = this.v.getInt32(this.o, false); this.o += 4; return x; }
  u64() { const x = this.v.getBigUint64(this.o, false); this.o += 8; return x; }
  i64() { const x = this.v.getBigInt64(this.o, false); this.o += 8; return x; }
  fixed(n) { const b = this.d.slice(this.o, this.o + n); this.o += n; return b; }
  opaque() { const n = this.u32(); const b = this.fixed(n); this.o += (4 - (n % 4)) % 4; return b; }
  str() { return td.decode(this.opaque()); }
  skip(n) { this.o += n; }
}

// ---- StrKey -------------------------------------------------------------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Encode(bytes) {
  let bits = 0, value = 0, out = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(s) {
  let bits = 0, value = 0; const out = [];
  for (const ch of s.toUpperCase().replace(/=+$/, "")) {
    const idx = B32.indexOf(ch); if (idx < 0) throw new Error("bad base32");
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
function crc16(data) {
  let crc = 0;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
function encodeStrKey(version, payload) {
  const body = new Uint8Array(1 + payload.length); body[0] = version; body.set(payload, 1);
  const c = crc16(body); const full = new Uint8Array(body.length + 2); full.set(body);
  full[body.length] = c & 255; full[body.length + 1] = (c >> 8) & 255;
  return base32Encode(full);
}
function decodeStrKey(s) {
  const raw = base32Decode(s); const body = raw.slice(0, raw.length - 2);
  return { version: body[0], payload: body.slice(1) };
}
const V_ACCOUNT = 0x30, V_CONTRACT = 0x10;
function contractHash(cid) { const d = decodeStrKey(cid); if (d.version !== V_CONTRACT) throw new Error("not a contract id"); return d.payload; }
function accountHash(addr) { const d = decodeStrKey(addr); if (d.version !== V_ACCOUNT) throw new Error("not an account id"); return d.payload; }

// ---- ScVal decode ---------------------------------------------------------
function decodeScAddress(r) {
  const sw = r.u32();
  if (sw === 0) { r.u32(); return encodeStrKey(V_ACCOUNT, r.fixed(32)); }
  if (sw === 1) return encodeStrKey(V_CONTRACT, r.fixed(32));
  throw new Error("unsupported ScAddress " + sw);
}
function decodeScMap(r) { const n = r.u32(); const out = []; for (let i = 0; i < n; i++) out.push([decodeScVal(r), decodeScVal(r)]); return out; }
function decodeScVal(r) {
  const c = r.u32();
  switch (c) {
    case 0: return { t: "bool", v: r.u32() !== 0 };
    case 1: return { t: "void" };
    case 2: { r.u32(); const k = r.u32(); if (k === 0) r.str(); return { t: "error" }; }
    case 3: return { t: "u32", v: r.u32() };
    case 4: return { t: "i32", v: r.i32() };
    case 5: return { t: "u64", v: r.u64() };
    case 6: return { t: "i64", v: r.i64() };
    case 7: return { t: "timepoint", v: r.u64() };
    case 8: return { t: "duration", v: r.u64() };
    case 9: return { t: "u128", v: (r.u64() << 64n) | r.u64() };
    case 10: return { t: "i128", v: (r.i64() << 64n) | r.u64() };
    case 13: return { t: "bytes", v: r.opaque() };
    case 14: return { t: "string", v: r.str() };
    case 15: return { t: "symbol", v: r.str() };
    case 16: { const present = r.u32(); if (present === 0) return { t: "vec", v: [] }; const n = r.u32(); const v = []; for (let i = 0; i < n; i++) v.push(decodeScVal(r)); return { t: "vec", v }; }
    case 17: { const present = r.u32(); return { t: "map", v: present === 0 ? [] : decodeScMap(r) }; }
    case 18: return { t: "address", v: decodeScAddress(r) };
    case 19: {
      const ex = r.u32();
      let wasmHash;
      if (ex === 0) wasmHash = bytesToHex(r.fixed(32));
      else if (ex === 1) {}
      else if (ex === 2) { const sw = r.u32(); r.skip(sw === 1 ? 32 : 36); r.skip(32); }
      const hasStorage = r.u32() !== 0;
      if (hasStorage) decodeScMap(r);
      return { t: "contract_instance", v: { wasmHash, hasStorage } };
    }
    case 20: return { t: "ledger_key_contract_instance" };
    default: throw new Error("unsupported ScVal " + c);
  }
}
export function scValToJs(v) {
  switch (v.t) {
    case "bool": case "u32": case "i32": case "string": case "symbol": return v.v;
    case "u64": case "i64": case "timepoint": case "duration": case "u128": case "i128": return v.v.toString();
    case "bytes": return bytesToHex(v.v);
    case "vec": return v.v.map(scValToJs);
    case "map": {
      if (v.v.every(([k]) => k.t === "symbol" || k.t === "string")) {
        const o = {}; for (const [k, val] of v.v) o[k.v] = scValToJs(val); return o;
      }
      return v.v.map(([k, val]) => [scValToJs(k), scValToJs(val)]);
    }
    case "address": return v.v;
    case "contract_instance": return v.v;
    default: return null;
  }
}

// ---- RPC --------------------------------------------------------------------
export async function rpc(rpcUrl, method, params) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`);
  return body.result;
}

async function getEntry(rpcUrl, key) {
  const r = await rpc(rpcUrl, "getLedgerEntries", { keys: [bytesToBase64(key)] });
  if (!r.entries || r.entries.length === 0) return null;
  return r.entries[0];
}
function bytesToBase64(b) { let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); }

function contractInstanceKey(cid) {
  return new Writer().u32(6).u32(1).fixed(contractHash(cid)).u32(20).u32(1).bytes();
}
function contractCodeKey(hashHex) {
  return new Writer().u32(7).fixed(hexToBytes(hashHex)).bytes();
}

export async function fetchContractWasm(rpcUrl, cid) {
  const inst = await getEntry(rpcUrl, contractInstanceKey(cid));
  if (!inst) throw new Error("contract instance not found");
  const ir = new Reader(b64ToBytes(inst.xdr));
  if (ir.u32() !== 6) throw new Error("unexpected entry type");
  ir.u32(); decodeScAddress(ir); decodeScVal(ir); ir.u32();
  const val = decodeScVal(ir);
  if (val.t !== "contract_instance" || !val.v.wasmHash) throw new Error("not a Wasm contract");
  const wasmHash = val.v.wasmHash;
  const codeEntry = await getEntry(rpcUrl, contractCodeKey(wasmHash));
  if (!codeEntry) throw new Error("Wasm code entry not found (archived?)");
  const cr = new Reader(b64ToBytes(codeEntry.xdr));
  if (cr.u32() !== 7) throw new Error("unexpected code entry");
  const ext = cr.i32();
  if (ext === 1) { cr.u32(); cr.skip(44); } else if (ext !== 0) throw new Error("unsupported code ext");
  cr.fixed(32);
  const code = cr.opaque();
  return { wasmHash, wasm: code, size: code.length, liveUntilLedgerSeq: codeEntry.liveUntilLedgerSeq };
}

function scvU32(n) { return new Writer().u32(3).u32(n).bytes(); }
function scvContract(cid) { return new Writer().u32(18).u32(1).fixed(contractHash(cid)).bytes(); }

function simulateEnvelope(cid, fn, argBytes) {
  const w = new Writer();
  w.u32(2).u32(0).fixed(new Uint8Array(32).fill(1)).u32(0);
  // seq i64 = 0
  w.u32(0).u32(0); w.u32(0).u32(0);
  w.u32(1).u32(0).u32(24).u32(0).u32(1).fixed(contractHash(cid)).str(fn).u32(argBytes.length);
  for (const a of argBytes) w.fixed(a);
  w.u32(0).u32(0).u32(0);
  return bytesToBase64(w.bytes());
}

export async function callView(rpcUrl, cid, fn, argBytes = []) {
  const r = await rpc(rpcUrl, "simulateTransaction", { transaction: simulateEnvelope(cid, fn, argBytes) });
  if (r.error) throw new Error(r.error);
  const first = r.results && r.results[0];
  if (!first || !first.xdr) return null;
  return scValToJs(decodeScVal(new Reader(b64ToBytes(first.xdr))));
}

export const registry = {
  stats: (rpcUrl, reg) => callView(rpcUrl, reg, "stats"),
  recent: (rpcUrl, reg, limit = 50) => callView(rpcUrl, reg, "list_recent", [scvU32(limit)]),
  latest: (rpcUrl, reg, cid) => callView(rpcUrl, reg, "get_latest", [scvContract(cid)]),
  history: (rpcUrl, reg, cid) => callView(rpcUrl, reg, "get_history", [scvContract(cid)]),
};

// ---- contractmetav0 (SEP-46/55/58) -------------------------------------------
function readLeb(b, p) { let r = 0, s = 0; while (true) { const x = b[p++]; r |= (x & 127) << s; if ((x & 128) === 0) break; s += 7; } return [r >>> 0, p]; }
export function parseWasmMeta(wasm) {
  if (!(wasm[0] === 0 && wasm[1] === 0x61 && wasm[2] === 0x73 && wasm[3] === 0x6d)) throw new Error("bad wasm magic");
  let p = 8; const parts = [];
  while (p < wasm.length) {
    const id = wasm[p++]; const [size, np] = readLeb(wasm, p); p = np; const end = p + size;
    if (id === 0) {
      const [nl, np2] = readLeb(wasm, p); const name = td.decode(wasm.slice(np2, np2 + nl));
      if (name === "contractmetav0") parts.push(wasm.slice(np2 + nl, end));
    }
    p = end;
  }
  const entries = [];
  for (const meta of parts) {
    let q = 0; const dv = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
    const rdStr = () => { const len = dv.getUint32(q, false); q += 4; const s = td.decode(meta.slice(q, q + len)); q += len + ((4 - (len % 4)) % 4); return s; };
    while (q < meta.length) {
      const kind = dv.getUint32(q, false); q += 4;
      if (kind !== 0) throw new Error("unsupported SCMetaEntry kind " + kind);
      entries.push({ key: rdStr(), val: rdStr() });
    }
  }
  return entries;
}
export function summarizeMeta(entries) {
  const m = { entries, bldopt: [], bldarg: [] };
  for (const { key, val } of entries) {
    if (key === "bldopt") m.bldopt.push(val);
    else if (key === "bldarg") m.bldarg.push(val);
    else if (["rsver", "rssdkver", "cliver", "bldimg", "source_sha256", "source_uri", "source_repo"].includes(key)) m[key] = val;
  }
  return m;
}

// ---- misc helpers -----------------------------------------------------------
export function looksLikeContractId(s) { return /^C[A-Z2-7]{55}$/.test(s); }
export function shortId(s, head = 6, tail = 6) { return s && s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s || ""; }
export function timestampMs(v) { const n = BigInt(v); return Number(n < 10n ** 12n ? n * 1000n : n); }
export { accountHash, scvU32, scvContract };
