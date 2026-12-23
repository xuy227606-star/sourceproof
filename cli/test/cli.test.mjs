import { test } from "node:test";
import assert from "node:assert/strict";

import {
  base32Decode,
  base32Encode,
  bytesToHex,
  contractIdToHash,
  crc16Xmodem,
  decodeScVal,
  encodeScVal,
  encodeStrKey,
  hashToContractId,
  hexToBytes,
  ledgerKeyContractCode,
  ledgerKeyContractInstance,
  Reader,
  Writer,
  buildSimulateEnvelope,
  scValToJs,
  scvAddressContract,
  scvU32,
  scvString,
  scvVoid,
} from "../src/xdr.ts";
import {
  buildCommandFromMeta,
  metaReplayArgs,
  parseMetaXdr,
  parseWasmMeta,
  summarizeMeta,
  validateSep58,
} from "../src/wasm-meta.ts";
import { parseSourceRepo } from "../src/verify.ts";

const SMOKE_CONTRACT = "CBEBVBW5YHMNYJIK65WEK4AWVL4N3JS77CL5AB47ZJKHNBZFUILICENY";
const SMOKE_HASH = "481a86ddc1d8dc250af76c457016aaf8dda65ff897d0079fca54768725a21681";

test("strkey: known contract id round-trips and CRC matches", () => {
  const h = contractIdToHash(SMOKE_CONTRACT);
  assert.equal(bytesToHex(h), SMOKE_HASH);
  assert.equal(hashToContractId(h), SMOKE_CONTRACT);
  // corrupting a character must fail the checksum
  assert.throws(() => contractIdToHash(SMOKE_CONTRACT.slice(0, -1) + "A"));
});

test("crc16-xmodem known vector", () => {
  // "123456789" → 0x31C3
  assert.equal(crc16Xmodem(new TextEncoder().encode("123456789")), 0x31c3);
  // Stellar account id from RFC-style vector: known account address
  const acct = "GBGEGSKGGDVIFKKMIWRLGTBO6XHWWGFRI5UKLL2DDRGMFVRTHCRHJN3E";
  const raw = base32Decode(acct);
  assert.equal(raw.length, 35);
  assert.equal(raw[0], 6 << 3);
});

test("base32 encode/decode round-trip", () => {
  const b = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  assert.deepEqual(base32Decode(base32Encode(b)), b);
});

test("XDR Writer/Reader primitives", () => {
  const w = new Writer().u32(0xdeadbeef).i32(-7).u64(2n ** 63n).i64(-5n).str("abc").opaque(new Uint8Array([1, 2, 3]));
  const r = new Reader(w.bytes());
  assert.equal(r.u32(), 0xdeadbeef);
  assert.equal(r.i32(), -7);
  assert.equal(r.u64(), 2n ** 63n);
  assert.equal(r.i64(), -5n);
  assert.equal(r.str(), "abc");
  assert.deepEqual([...r.opaque()], [1, 2, 3]);
  assert.equal(r.remaining, 0);
});

test("ScVal round-trip for the variants used by read-only calls", () => {
  const values = [scvVoid(), scvU32(42), scvString("hello"), scvAddressContract(SMOKE_CONTRACT)];
  for (const v of values) {
    const w = new Writer();
    encodeScVal(w, v);
    const back = decodeScVal(new Reader(w.bytes()));
    assert.deepEqual(back, v);
  }
  const w = new Writer();
  encodeScVal(w, scvString("hi"));
  assert.equal(scValToJs(decodeScVal(new Reader(w.bytes()))), "hi");
});

test("ledger keys have the expected LedgerKey discriminant and layout", () => {
  const ki = ledgerKeyContractInstance(SMOKE_CONTRACT);
  // ContractData = 6, ScAddress Contract = 1, ScVal LedgerKeyContractInstance = 20, Persistent = 1
  const r = new Reader(ki);
  assert.equal(r.u32(), 6);
  assert.equal(r.u32(), 1);
  assert.equal(bytesToHex(r.fixed(32)), SMOKE_HASH);
  assert.equal(r.u32(), 20);
  assert.equal(r.u32(), 1);
  assert.equal(r.remaining, 0);

  const kc = ledgerKeyContractCode(SMOKE_HASH);
  const rc = new Reader(kc);
  assert.equal(rc.u32(), 7);
  assert.equal(bytesToHex(rc.fixed(32)), SMOKE_HASH);
});

test("simulate envelope encodes an InvokeHostFunction operation", () => {
  const b64 = buildSimulateEnvelope(SMOKE_CONTRACT, "stats", []);
  const r = new Reader(new Uint8Array(Buffer.from(b64, "base64")));
  assert.equal(r.u32(), 2); // ENVELOPE_TYPE_TX
  assert.equal(r.u32(), 0); // ed25519 source
  r.skip(32);
  assert.equal(r.u32(), 0); // fee
  r.skip(8); // seq
  assert.equal(r.u32(), 0); // preconditions
  assert.equal(r.u32(), 0); // memo
  assert.equal(r.u32(), 1); // one op
  assert.equal(r.u32(), 0); // optional source absent
  assert.equal(r.u32(), 24); // InvokeHostFunction
  assert.equal(r.u32(), 0); // InvokeContract
  assert.equal(r.u32(), 1);
  assert.equal(bytesToHex(r.fixed(32)), SMOKE_HASH);
  assert.equal(r.str(), "stats");
  assert.equal(r.u32(), 0); // no args
});

// ---- wasm-meta -----------------------------------------------------------

function xdrU32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}
function xdrStr(s) {
  const bytes = Buffer.from(s, "utf8");
  const pad = (4 - (bytes.length % 4)) % 4;
  return Buffer.concat([xdrU32(bytes.length), bytes, Buffer.alloc(pad)]);
}
function leb(n) {
  const out = [];
  do {
    let byte = n & 0x7f;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return Buffer.from(out);
}
function makeWasmWithMeta(entries, extraCustom = false) {
  const parts = [Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])];
  // an unrelated code-like section (type section id=1) to be skipped
  parts.push(Buffer.concat([Buffer.from([1]), leb(4), Buffer.from([0, 112, 1, 2])]));
  if (extraCustom) {
    const name = Buffer.from("producers");
    const payload = Buffer.concat([leb(name.length), name, Buffer.from([1, 2, 3])]);
    parts.push(Buffer.concat([Buffer.from([0]), leb(payload.length), payload]));
  }
  const meta = Buffer.concat(entries.flatMap(([k, v]) => [xdrU32(0), xdrStr(k), xdrStr(v)]));
  const name = Buffer.from("contractmetav0");
  const payload = Buffer.concat([leb(name.length), name, meta]);
  parts.push(Buffer.concat([Buffer.from([0]), leb(payload.length), payload]));
  return new Uint8Array(Buffer.concat(parts));
}

const SAMPLE_ENTRIES = [
  ["rsver", "1.100.1"],
  ["rssdkver", "30.1.0#1a4c2e0f4e8026575e3b810dc67b49386d3b8cc4"],
  ["cliver", "30.1.0#91ab0ef30cfe5c01264433970f496d54fac70b7a"],
  ["bldimg", "docker.io/stellar/stellar-cli:30.1.0@sha256:" + "a".repeat(64)],
  ["bldopt", "--package=verification-registry"],
  ["bldopt", "--locked"],
  ["source_uri", "https://example.org/source.tar.gz"],
  ["source_sha256", "b".repeat(64)],
  ["source_repo", "github:xuy227606-star/sourceproof"],
];

test("contractmetav0 is parsed from a wasm custom section in file order", () => {
  const wasm = makeWasmWithMeta(SAMPLE_ENTRIES, true);
  const entries = parseWasmMeta(wasm);
  assert.equal(entries.length, SAMPLE_ENTRIES.length);
  assert.deepEqual(entries.map((e) => [e.key, e.val]), SAMPLE_ENTRIES);

  const m = summarizeMeta(entries);
  assert.equal(m.rsver, "1.100.1");
  assert.equal(m.cliver, "30.1.0#91ab0ef30cfe5c01264433970f496d54fac70b7a");
  assert.equal(m.bldimg.startsWith("docker.io/stellar/stellar-cli:30.1.0@sha256:"), true);
  assert.deepEqual(m.bldopt, ["--package=verification-registry", "--locked"]);
  assert.deepEqual(m.bldarg, []);
  assert.equal(m.source_sha256, "b".repeat(64));
  assert.equal(m.source_repo, "github:xuy227606-star/sourceproof");
  assert.deepEqual(validateSep58(m), []);
});

test("wasm without contractmetav0 yields an empty list", () => {
  const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x00, 0x70, 0x01, 0x02]);
  assert.deepEqual(parseWasmMeta(wasm), []);
  assert.throws(() => parseWasmMeta(new Uint8Array([1, 2, 3])));
});

test("SEP-58 validation warns about unpinned bldimg and missing --locked", () => {
  const m = summarizeMeta([
    { key: "source_sha256", val: "c".repeat(64) },
    { key: "bldimg", val: "stellar/stellar-cli:30.1.0" },
    { key: "bldopt", val: "--profile=release" },
  ]);
  const warnings = validateSep58(m).join("\n");
  assert.match(warnings, /bldimg is not digest-pinned/);
  assert.match(warnings, /no --locked/);
  const noSrc = validateSep58(summarizeMeta([])).join("\n");
  assert.match(noSrc, /source_sha256 is missing/);
});

test("build command and meta replay reconstruct the original invocation", () => {
  const m = summarizeMeta(SAMPLE_ENTRIES.map(([key, val]) => ({ key, val })));
  assert.deepEqual(buildCommandFromMeta(m), ["contract", "build", "--package=verification-registry", "--locked"]);
  const replay = metaReplayArgs(m);
  // rsver/rssdkver/cliver are re-added by stellar-cli and must not be replayed
  assert.deepEqual(replay, [
    "--meta",
    `bldimg=${m.bldimg}`,
    "--meta",
    "bldopt=--package=verification-registry",
    "--meta",
    "bldopt=--locked",
    "--meta",
    "source_uri=https://example.org/source.tar.gz",
    "--meta",
    `source_sha256=${"b".repeat(64)}`,
    "--meta",
    "source_repo=github:xuy227606-star/sourceproof",
  ]);
  // bldarg replaces the implicit `contract build`
  const withArg = summarizeMeta([{ key: "bldarg", val: "cargo" }, { key: "bldarg", val: "build" }, { key: "bldopt", val: "--locked" }]);
  assert.deepEqual(buildCommandFromMeta(withArg), ["cargo", "build", "--locked"]);
});

test("parseMetaXdr rejects unsupported SCMetaEntry kinds", () => {
  assert.throws(() => parseMetaXdr(xdrU32(1)), /unsupported SCMetaEntry kind/);
});

test("parseSourceRepo accepts GitHub shorthands", () => {
  assert.deepEqual(parseSourceRepo("github:xuy227606-star/sourceproof"), { owner: "xuy227606-star", repo: "sourceproof" });
  assert.deepEqual(parseSourceRepo("https://github.com/xuy227606-star/sourceproof"), { owner: "xuy227606-star", repo: "sourceproof" });
  assert.equal(parseSourceRepo("gitlab:foo/bar"), null);
  assert.equal(parseSourceRepo(undefined), null);
});
