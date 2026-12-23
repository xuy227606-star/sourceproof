// SourceProof explorer — hash-routed single-page app.
//
//   #/                home: live registry stats + latest attestations + explainer
//   #/c/<contract>    contract report: status, byte-for-byte hash comparison,
//                     SEP-58 metadata, checklist, rebuild receipt, history timeline,
//                     copyable CLI command.
//
// Live data comes straight from Stellar RPC (no backend, no cookies, no analytics).
// If RPC is unreachable the bundled snapshot in ./data/snapshot.json is shown.

import {
  registry,
  fetchContractWasm,
  parseWasmMeta,
  summarizeMeta,
  looksLikeContractId,
  shortId,
  timestampMs,
} from "./rpc.js";

const state = { cfg: null, snapshot: null, mode: "loading" };

const $ = (sel, root = document) => root.querySelector(sel);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function fmtTime(v) {
  if (v === undefined || v === null || v === "") return "—";
  try {
    const ms = timestampMs(v);
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return String(v);
    return d.toISOString().replace("T", " ").slice(0, 19) + " UTC";
  } catch {
    return String(v);
  }
}

function methodLabel(m) {
  if (Number(m) === 1) return "Rebuild";
  if (Number(m) === 2) return "Attestation";
  if (Number(m) === 3) return "Rebuild + Attestation";
  return `Method ${m}`;
}

function setPill(mode) {
  const pill = $("#net-pill");
  const label = $("#net-label");
  if (!pill || !state.cfg) return;
  const netName = state.cfg.network === "mainnet" ? "Stellar Mainnet" : state.cfg.network === "testnet" ? "Stellar Testnet" : state.cfg.network;
  pill.classList.remove("snapshot", "offline");
  if (mode === "live") {
    label.textContent = `${netName} · live RPC`;
  } else if (mode === "snapshot") {
    pill.classList.add("snapshot");
    label.textContent = `${netName} · bundled snapshot`;
  } else {
    pill.classList.add("offline");
    label.textContent = `${netName} · RPC unreachable`;
  }
}

// ---------------------------------------------------------------------------
// data access (live → snapshot fallback)
// ---------------------------------------------------------------------------

async function loadHome() {
  const { cfg } = state;
  try {
    const [stats, recent] = await Promise.all([
      registry.stats(cfg.rpc_url, cfg.registry_id),
      registry.recent(cfg.rpc_url, cfg.registry_id, 50),
    ]);
    state.mode = "live";
    return { stats, recent: recent || [] };
  } catch (e) {
    if (state.snapshot) {
      state.mode = "snapshot";
      return { stats: state.snapshot.stats, recent: state.snapshot.attestations || [], error: e.message };
    }
    state.mode = "offline";
    return { stats: null, recent: [], error: e.message };
  }
}

async function loadContract(cid) {
  const { cfg } = state;
  try {
    const [latest, history, wasm] = await Promise.all([
      registry.latest(cfg.rpc_url, cfg.registry_id, cid),
      registry.history(cfg.rpc_url, cfg.registry_id, cid),
      fetchContractWasm(cfg.rpc_url, cid),
    ]);
    let meta = null;
    try {
      meta = summarizeMeta(parseWasmMeta(wasm.wasm));
    } catch {
      meta = null;
    }
    const receipt = await fetch(`./data/reports/${cid}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    state.mode = "live";
    return { latest, history: history || [], wasm, meta, receipt };
  } catch (e) {
    const snap = state.snapshot;
    const c = snap && snap.contracts ? snap.contracts[cid] : null;
    if (c) {
      state.mode = "snapshot";
      const history = (snap.attestations || [])
        .filter((a) => a.contract_id === cid)
        .slice()
        .reverse();
      return {
        latest: history[history.length - 1] ?? null,
        history,
        wasm: c.wasm_hash ? { wasmHash: c.wasm_hash, size: c.wasm_size } : null,
        meta: c.meta || null,
        receipt: c.receipt || null,
        offline: e.message,
      };
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// home view
// ---------------------------------------------------------------------------

function statusBadgeForAttestation(a) {
  if (a.revoked) return `<span class="badge bad">revoked</span>`;
  if (Number(a.method) === 2) return `<span class="badge violet">attestation</span>`;
  return `<span class="badge ok">✓ verified</span>`;
}

async function renderHome() {
  const app = $("#app");
  const { cfg } = state;
  const { stats, recent } = await loadHome();
  setPill(state.mode);

  const samples = (cfg.contracts || [])
    .map(
      (c) =>
        `<a class="chip" href="#/c/${esc(c.contract_id)}" title="${esc(c.description || "")}">${esc(c.name)} · ${esc(shortId(c.contract_id))}</a>`,
    )
    .join("");

  const externals = cfg.external_contracts || [];
  const externalChips = externals
    .map(
      (c) =>
        `<a class="chip chip-external" href="#/c/${esc(c.contract_id)}" title="${esc(c.description || "")}">${esc(c.name)} · ${esc(shortId(c.contract_id))}<span class="chip-tag">${esc(c.status || "metadata_missing")}</span></a>`,
    )
    .join("");
  const externalCards = externals
    .map(
      (c) => `<a class="card ext-card" href="#/c/${esc(c.contract_id)}">
        <div class="ext-card-head"><h3>${esc(c.name)}</h3><span class="badge warn">${esc(c.status || "metadata_missing")}</span></div>
        <p>${esc(c.description || "")}</p>
        <div class="ext-meta"><span class="mono">${esc(c.contract_id)}</span></div>
        <div class="ext-meta"><span class="badge neutral">run the CLI report →</span></div>
      </a>`,
    )
    .join("");

  const rows = recent.length
    ? recent
        .slice(0, 12)
        .map((a) => {
          const rowCls = a.revoked ? "opacity:.6" : "";
          return `<a class="list-row" href="#/c/${esc(a.contract_id)}" style="${rowCls}">
            <span class="mono" title="${esc(a.contract_id)}">${esc(shortId(a.contract_id, 10, 8))}</span>
            <span class="mono hide-mobile" title="${esc(a.wasm_hash)}">${esc(shortId(a.wasm_hash, 10, 8))}</span>
            <span class="hide-mobile">${esc(methodLabel(a.method))}</span>
            <span class="hide-mobile muted">${esc(fmtTime(a.verified_at).slice(0, 10))}</span>
            <span>${statusBadgeForAttestation(a)}</span>
          </a>`;
        })
        .join("")
    : `<div class="empty">No attestations recorded yet. Run <code>sourceproof attest &lt;contract-id&gt;</code> to write the first one.</div>`;

  const snapshotNote =
    state.mode === "snapshot"
      ? `<div class="notice warn">Live RPC is unreachable right now — showing the bundled snapshot generated ${esc(fmtTime(new Date(state.snapshot.generated_at).getTime() * 1)).replace("UTC", "UTC")}.</div>`
      : "";

  app.innerHTML = `
  <section class="hero">
    <div class="container">
      <span class="eyebrow">SEP-58 · SEP-55 · Soroban on Stellar ${esc(cfg.network)}</span>
      <h1 class="hero-title">Don't trust the badge.<br /><span class="grad">Rebuild it yourself.</span></h1>
      <p class="hero-sub">
        SourceProof checks that a Soroban contract's on-chain Wasm was built <strong>byte-for-byte</strong> from the source it
        claims. It fetches the Wasm, reads the embedded <strong>SEP-58</strong> build metadata, rebuilds from the source archive in a
        clean directory, compares SHA-256 hashes and records the verdict in an on-chain <strong>verification registry</strong>.
      </p>
      <form class="searchbar" id="lookup-form" autocomplete="off">
        <input id="lookup-input" type="text" spellcheck="false" placeholder="Paste a contract ID (C…)" aria-label="Contract ID" />
        <button class="btn" type="submit">Verify contract</button>
      </form>
      <div class="sample-chips">
        <span>Try verified:</span>
        ${samples || `<span class="chip">contracts appear here after deployment</span>`}
      </div>
      <div class="sample-chips external-chips">
        <span>External contracts tested:</span>
        ${externalChips}
      </div>

      <div class="stats">
        <div class="stat"><div class="num">${esc(stats?.attestations ?? "—")}</div><div class="lbl">Attestations on-chain</div></div>
        <div class="stat"><div class="num">${esc(stats?.contracts ?? "—")}</div><div class="lbl">Contracts covered</div></div>
        <div class="stat"><div class="num">${esc(stats?.wasms ?? "—")}</div><div class="lbl">Distinct Wasm hashes</div></div>
        <div class="stat"><div class="num">${esc(stats?.revocations ?? "—")}</div><div class="lbl">Revocations</div></div>
      </div>
      ${snapshotNote}
    </div>
  </section>

  <section class="block">
    <div class="container">
      <div class="section-head">
        <div>
          <h2 class="sec">Latest on-chain attestations</h2>
          <p class="sec-sub">Read live from the <code>verification-registry</code> contract <span class="mono">${esc(shortId(cfg.registry_id, 8, 6))}</span> via <code>list_recent</code> — no indexer, no backend.</p>
        </div>
        <span class="badge neutral">registry · ${esc(shortId(cfg.registry_id, 6, 6))}</span>
      </div>
      <div class="list">
        <div class="list-row header"><span>Contract</span><span>Wasm SHA-256</span><span>Method</span><span>Date</span><span>Status</span></div>
        ${rows}
      </div>
    </div>
  </section>

  <section class="block" id="external">
    <div class="container">
      <div class="section-head">
        <div>
          <h2 class="sec">External contracts tested — the real-world contrast</h2>
          <p class="sec-sub">Two well-known contracts already deployed on Stellar testnet (from the Stellar Registry), run through the same <code>sourceproof verify</code> CLI untouched. Both embed partial build metadata but no SEP-58 <code>source_sha256</code>, so neither can be rebuilt from a content-addressed source archive: <code>metadata_missing</code> (exit 2).</p>
        </div>
        <span class="badge warn">external · not built by SourceProof</span>
      </div>
      <div class="grid cols-2">
        ${externalCards || `<div class="empty">No external contracts recorded.</div>`}
      </div>
    </div>
  </section>

  <section class="block" id="how">
    <div class="container">
      <div class="section-head">
        <div>
          <h2 class="sec">How a verification works</h2>
          <p class="sec-sub">Five deterministic steps, all reproducible by anyone with the open-source CLI.</p>
        </div>
      </div>
      <div class="grid cols-3">
        <div class="card"><div class="step-num">1</div><h3>Fetch the on-chain Wasm</h3><p>Read the contract instance from Stellar RPC to find its Wasm hash, then fetch the exact Wasm bytes and hash them.</p></div>
        <div class="card"><div class="step-num">2</div><h3>Read SEP-58 metadata</h3><p>Parse the <code>contractmetav0</code> custom section: <code>source_sha256</code>, <code>source_uri</code>, <code>bldimg</code>, <code>bldopt</code>, <code>rsver</code>, <code>cliver</code>.</p></div>
        <div class="card"><div class="step-num">3</div><h3>Verify the source archive</h3><p>Download the source tarball and check its SHA-256 equals the embedded <code>source_sha256</code>. A single changed byte fails here.</p></div>
        <div class="card"><div class="step-num">4</div><h3>Rebuild in a clean directory</h3><p>Extract the archive into a fresh temp dir and replay the recorded build command (<code>bldopt</code>) with the recorded toolchain.</p></div>
        <div class="card"><div class="step-num">5</div><h3>Compare bytes &amp; attest</h3><p>Compare rebuilt vs on-chain Wasm byte-for-byte. On a match, write the receipt hash into the on-chain registry.</p></div>
        <div class="card"><div class="step-num">✓</div><h3>Check it yourself</h3><p>Every contract page gives you a one-line command: <code>npx sourceproof verify &lt;contract-id&gt;</code>.</p></div>
      </div>
    </div>
  </section>

  <section class="block">
    <div class="container">
      <div class="boundary">
        <h3>What a verified badge means — and what it does not</h3>
        <p><strong>It means:</strong> the exact Wasm bytes deployed on-chain are reproducible from the source archive whose SHA-256 is committed in the contract's own metadata, using the recorded toolchain. Change one byte of source or build flags and the hashes diverge.</p>
        <p><strong>It does not mean:</strong> the source is safe or audited, or that the attestor is trustworthy. This explorer does not rebuild contracts in your browser — it shows the on-chain record and the bundled receipts; the CLI does the rebuild on your machine so you don't have to trust our server.</p>
      </div>
    </div>
  </section>`;

  const form = $("#lookup-form");
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const v = $("#lookup-input").value.trim();
    if (looksLikeContractId(v)) location.hash = `#/c/${v}`;
    else {
      const input = $("#lookup-input");
      input.setCustomValidity("Enter a Stellar contract ID starting with C (56 characters).");
      input.reportValidity();
      setTimeout(() => input.setCustomValidity(""), 2000);
    }
  });
}

// ---------------------------------------------------------------------------
// contract detail view
// ---------------------------------------------------------------------------

const CHECK_ICON = { pass: "✅", fail: "❌", warn: "⚠️", skip: "⏭️", info: "ℹ️" };

function highlightDiff(a, b, diffAt) {
  if (!a) return esc(b || "");
  if (!b) return esc(a || "");
  if (a === b) return `<span class="diff-eq">${esc(a)}</span>`;
  let out = "";
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ca = a[i] ?? "";
    const cb = b[i] ?? "";
    if (ca === cb) out += `<span class="diff-eq">${esc(ca)}</span>`;
    else if (diffAt !== null && diffAt !== undefined && i === diffAt) out += `<span class="diff-at">${esc(cb)}</span>`;
    else out += `<span class="diff-at">${esc(cb)}</span>`;
  }
  return out;
}

function statusOf(d) {
  const { latest, wasm, receipt } = d;
  if (!latest) {
    if (receipt && receipt.status === "metadata_missing") {
      return {
        cls: "warn",
        label: "metadata_missing · not verifiable",
        note: "The on-chain Wasm has no SEP-58 source_sha256, so there is no content-addressed source archive to rebuild from. SourceProof reports this honestly (CLI exit 2) instead of showing a badge.",
      };
    }
    return { cls: "neutral", label: "Not attested", note: "No verification attestation has been recorded for this contract yet." };
  }
  const wasmMatches = wasm && String(latest.wasm_hash).toLowerCase() === String(wasm.wasmHash).toLowerCase();
  if (latest.revoked) {
    return {
      cls: "bad",
      label: "Attestation revoked",
      note: latest.revoke_reason ? `Revoked: ${latest.revoke_reason}` : "An attestor revoked this attestation.",
    };
  }
  if (!wasmMatches) {
    return {
      cls: "warn",
      label: "Wasm changed since attestation",
      note: "The contract's current on-chain Wasm hash differs from the hash recorded in the latest attestation.",
    };
  }
  if (receipt && receipt.status && receipt.status !== "verified") {
    return { cls: "warn", label: `Receipt: ${receipt.status}`, note: "The bundled verification receipt did not end in a verified state." };
  }
  return {
    cls: "ok",
    label: "✓ Rebuild verified",
    note: "The on-chain Wasm hash equals the hash produced by rebuilding the attested source archive in a clean directory.",
  };
}

function renderChecks(d) {
  const { receipt, latest, wasm, meta } = d;
  if (receipt && Array.isArray(receipt.checks) && receipt.checks.length) {
    const html = receipt.checks
      .map(
        (c) =>
          `<div class="check-item"><span class="ico">${CHECK_ICON[c.status] || "•"}</span><div><div class="t">${esc(c.title || c.id)}</div><div class="d">${esc(c.detail)}</div></div></div>`,
      )
      .join("");
    if (receipt.status === "metadata_missing") {
      return (
        html +
        `<div class="check-item"><span class="ico">ℹ️</span><div><div class="t">Independent rebuild not possible</div><div class="d">SEP-58 source_sha256 is absent from the Wasm, so there is no content-addressed source archive to rebuild. This is typical of contracts already deployed on Stellar testnet.</div></div></div>`
      );
    }
    return html;
  }
  // Derived checklist when no receipt JSON is bundled
  const items = [];
  items.push({ status: wasm ? "pass" : "fail", title: "Fetch on-chain Wasm from Stellar RPC", detail: wasm ? `sha256 ${wasm.wasmHash}${wasm.size ? ` · ${wasm.size} bytes` : ""}` : "Wasm not found" });
  items.push({
    status: meta && meta.source_sha256 ? "pass" : "warn",
    title: "SEP-58 source_sha256 in contractmetav0",
    detail: meta && meta.source_sha256 ? meta.source_sha256 : "no SEP-58 metadata found in the on-chain Wasm",
  });
  if (latest) {
    const match = wasm && String(latest.wasm_hash).toLowerCase() === String(wasm.wasmHash).toLowerCase();
    items.push({ status: match ? "pass" : "fail", title: "Attested Wasm hash == on-chain Wasm hash", detail: match ? "attestation matches the current Wasm" : "MISMATCH between attestation and on-chain Wasm" });
    items.push({ status: latest.revoked ? "fail" : "pass", title: "Attestation is active on-chain", detail: `id #${latest.id} · attestor ${latest.attestor}${latest.revoked ? " · REVOKED" : ""}` });
  } else {
    items.push({ status: "skip", title: "On-chain attestation", detail: "none recorded for this contract" });
  }
  items.push({ status: "info", title: "Independent rebuild", detail: "Run the CLI command below to rebuild the source archive and compare bytes on your machine." });
  return items
    .map((c) => `<div class="check-item"><span class="ico">${CHECK_ICON[c.status] || "•"}</span><div><div class="t">${esc(c.title)}</div><div class="d">${esc(c.detail)}</div></div></div>`)
    .join("");
}

async function renderContract(cid) {
  const app = $("#app");
  const { cfg } = state;
  if (!looksLikeContractId(cid)) {
    app.innerHTML = `<div class="container crumbs"><a href="#/">← Explorer</a></div><div class="container"><div class="notice bad">Not a contract ID: ${esc(cid)}</div></div>`;
    return;
  }
  app.innerHTML = `<div class="container loading">Reading ${esc(shortId(cid, 10, 8))} from Stellar ${esc(cfg.network)}…</div>`;
  let d;
  try {
    d = await loadContract(cid);
  } catch (e) {
    setPill("offline");
    app.innerHTML = `<div class="container crumbs"><a href="#/">← Explorer</a></div>
      <div class="container"><h1 class="detail-title" style="margin-top:14px">${esc(shortId(cid, 12, 10))}</h1>
      <div class="notice bad">Could not read this contract: ${esc(e.message)}</div>
      <p class="muted">Check that the contract ID exists on Stellar ${esc(cfg.network)} and that your browser can reach <code>${esc(cfg.rpc_url)}</code>.</p></div>`;
    return;
  }
  setPill(state.mode);

  const { latest, history, wasm, meta, receipt } = d;
  const st = statusOf(d);
  const known = (cfg.contracts || []).find((c) => c.contract_id === cid);
  const ext = (cfg.external_contracts || []).find((c) => c.contract_id === cid);
  const title = known ? known.name : ext ? ext.name : "Contract report";
  const externalNote = ext
    ? `<div class="notice warn" style="margin-top:14px"><strong>External testnet contract — not built by SourceProof.</strong> ${esc(ext.description || "")}</div>`
    : "";
  const expertUrl = `${cfg.explorer}/contract/${cid}`;
  const cliCmd = `npx sourceproof verify ${cid} --network ${cfg.network}`;

  const onchainHash = wasm?.wasmHash || null;
  const rebuiltHash = receipt?.rebuilt_wasm_sha256 || null;
  const diffAt = receipt?.first_diff_offset ?? null;

  const metaRows = meta
    ? [
        ["rsver (Rust)", meta.rsver],
        ["rssdkver (Soroban SDK)", meta.rssdkver],
        ["cliver (Stellar CLI)", meta.cliver],
        ["bldimg", meta.bldimg],
        ["bldopt", (meta.bldopt || []).join(" ")],
        ["bldarg", (meta.bldarg || []).join(" ")],
        ["source_sha256", meta.source_sha256],
        ["source_uri", meta.source_uri],
        ["source_repo", meta.source_repo],
      ]
    : [];
  const metaHtml = meta
    ? `<div class="kv">
        ${metaRows
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => {
            const isUri = k === "source_uri" && /^https?:\/\//.test(String(v));
            const val = isUri
              ? `<a href="${esc(v)}" rel="noopener" target="_blank" style="color:var(--mint)">${esc(v)}</a>`
              : `<span class="mono">${esc(v)}</span>`;
            return `<div class="k">${esc(k)}</div><div class="v">${val}</div>`;
          })
          .join("")}
      </div>
      ${meta.warnings && meta.warnings.length ? `<div class="notice warn" style="margin-top:14px">${meta.warnings.map(esc).join("<br>")}</div>` : ""}`
    : `<p class="muted">No <code>contractmetav0</code> metadata was found in this contract's Wasm — it was not built with SEP-58 metadata, so it cannot be rebuilt from source.</p>`;

  const timeline = history.length
    ? history
        .slice()
        .reverse()
        .map((a) => {
          const links = [];
          if (a.report_uri) links.push(`<a href="${esc(a.report_uri)}" rel="noopener" target="_blank" style="color:var(--mint)">receipt ↗</a>`);
          if (a.source_uri) links.push(`<a href="${esc(a.source_uri)}" rel="noopener" target="_blank" style="color:var(--mint)">source archive ↗</a>`);
          return `<li class="${a.revoked ? "revoked" : ""}">
            <div class="when">${esc(fmtTime(a.verified_at))}</div>
            <div class="what">${a.revoked ? `<span class="badge bad">revoked</span>` : `<span class="badge ok">active</span>`} attestation <strong>#${esc(a.id)}</strong> · ${esc(methodLabel(a.method))} · by <span class="mono">${esc(shortId(a.attestor, 6, 6))}</span></div>
            <div class="sub">wasm ${esc(a.wasm_hash)}<br>source ${esc(a.source_sha256)}${a.revoked && a.revoke_reason ? `<br><span style="color:var(--red)">revoked: ${esc(a.revoke_reason)}</span>` : ""}${links.length ? "<br>" + links.join(" · ") : ""}</div>
          </li>`;
        })
        .join("")
    : `<li style="border-left-color:var(--border)"><div class="what muted">No attestations yet.</div></li>`;

  const buildStatusCls = receipt
    ? receipt.status === "verified"
      ? "ok"
      : receipt.status === "failed"
        ? "bad"
        : "warn"
    : "neutral";
  const rebuildBlock =
    receipt && receipt.status === "metadata_missing"
      ? `<p class="muted">Not rebuilt: verification stopped at step 2 because the Wasm has no SEP-58 source_sha256 (status: metadata_missing, CLI exit 2). The report was left exactly as produced.</p>`
      : receipt?.rebuild
    ? `<div class="kv">
        <div class="k">method</div><div class="v mono">${esc(receipt.rebuild.method)}</div>
        <div class="k">exit code</div><div class="v mono">${esc(receipt.rebuild.exit_code)}</div>
        <div class="k">duration</div><div class="v mono">${esc(receipt.rebuild.duration_ms)} ms</div>
        <div class="k">local stellar</div><div class="v mono">${esc(receipt.rebuild.environment?.stellar_version || "—")}</div>
        <div class="k">local rustc</div><div class="v mono">${esc(receipt.rebuild.environment?.rustc_version || "—")}</div>
        <div class="k">environment match</div><div class="v">${
          receipt.rebuild.environment?.environment_match === true
            ? `<span class="badge ok">matches recorded rsver/cliver</span>`
            : receipt.rebuild.environment?.environment_match === false
              ? `<span class="badge warn">different toolchain</span>`
              : "—"
        }</div>
      </div>
      <div class="cmd" style="margin-top:14px"><code>${esc((receipt.rebuild.command || []).join(" "))}</code></div>`
    : `<p class="muted">${
        receipt
          ? "No rebuild block in the bundled receipt (run with --no-rebuild?)."
          : "No bundled receipt for this contract — run the CLI command below to produce one."
      }</p>`;

  app.innerHTML = `
  <div class="container crumbs"><a href="#/">← Explorer</a> <span class="dim">/</span> <span>${esc(shortId(cid, 8, 6))}</span></div>
  <div class="container">
    <div class="detail-head">
      <div>
        <h1 class="detail-title">${esc(title)}</h1>
        <div class="id-line"><span>${esc(cid)}</span>
          <button class="copy-btn" data-copy="${esc(cid)}">copy</button>
          <a href="${esc(expertUrl)}" rel="noopener" target="_blank" class="badge neutral">Stellar Expert ↗</a>
        </div>
      </div>
      <div style="text-align:right">
        <span class="badge ${st.cls}" style="font-size:.86rem;padding:7px 13px">${esc(st.label)}</span>
        <div class="muted" style="font-size:.8rem;max-width:340px;margin-top:8px">${esc(st.note)}</div>
      </div>
    </div>

    ${state.mode === "snapshot" ? `<div class="notice warn">Offline: showing the bundled snapshot from ${esc(state.snapshot.generated_at)}.</div>` : ""}
    ${externalNote}

    <div class="grid cols-2" style="margin-top:18px">
      <div class="card">
        <h3>Byte-for-byte SHA-256 comparison</h3>
        <div class="hash-block">
          <div class="hash-row"><span class="lbl">on-chain Wasm</span><span>${onchainHash ? highlightDiff(null, onchainHash, null).replace('class="diff-at"', 'class="diff-eq"') : "—"}${wasm?.size ? `<span class="muted" style="font-family:var(--sans);font-size:.78rem"> · ${esc(wasm.size)} bytes</span>` : ""}</span></div>
          <div class="hash-row"><span class="lbl">rebuilt from source</span><span>${
            rebuiltHash
              ? highlightDiff(rebuiltHash, rebuiltHash, null) + `<span class="muted" style="font-family:var(--sans);font-size:.78rem"> · ${esc(receipt.rebuilt_wasm_size ?? "?")} bytes</span>`
              : meta?.source_sha256
                ? `<span class="muted" style="font-family:var(--sans)">not bundled — run the CLI to reproduce</span>`
                : `<span class="muted" style="font-family:var(--sans)">not possible — the Wasm has no SEP-58 source_sha256</span>`
          }</span></div>
        </div>
        <div style="margin-top:12px">
          ${
            rebuiltHash && onchainHash
              ? rebuiltHash.toLowerCase() === onchainHash.toLowerCase()
                ? `<span class="badge ok">identical · ${esc(receipt.rebuilt_wasm_size)} bytes</span>`
                : `<span class="badge bad">mismatch at byte ${esc(diffAt ?? "?")}</span>`
              : latest
                ? String(latest.wasm_hash).toLowerCase() === String(onchainHash).toLowerCase()
                  ? `<span class="badge ok">attested hash == on-chain hash</span>`
                  : `<span class="badge bad">attested hash ≠ on-chain hash</span>`
                : meta?.source_sha256
                  ? `<span class="badge neutral">no comparison yet</span>`
                  : `<span class="badge warn">no SEP-58 source_sha256 · cannot rebuild</span>`
          }
        </div>
      </div>

      <div class="card">
        <h3>Verify it yourself</h3>
        <p style="margin-bottom:12px">The explorer never asks you to trust it. Re-run the verification locally — it fetches the Wasm, checks the archive hash, rebuilds in a clean temp directory and compares bytes.</p>
        <div class="cmd"><code>${esc(cliCmd)}</code><button class="copy-btn" data-copy="${esc(cliCmd)}">copy</button></div>
        ${meta?.source_uri ? `<p class="muted" style="margin-top:10px;font-size:.8rem">Source archive: <a href="${esc(meta.source_uri)}" target="_blank" rel="noopener" style="color:var(--mint)">${esc(shortId(meta.source_uri, 42, 20))}</a></p>` : ""}
      </div>
    </div>

    <section class="block">
      <div class="section-head"><h2 class="sec">Verification checklist</h2><span class="muted" style="font-size:.82rem">${receipt ? `receipt ${esc(shortId(receipt.receipt_sha256 || "", 10, 6))}` : "derived from chain"}</span></div>
      <div class="card"><div class="check-list">${renderChecks(d)}</div></div>
    </section>

    <section class="block">
      <div class="section-head"><h2 class="sec">SEP-58 build metadata</h2><span class="muted" style="font-size:.82rem">from <code>contractmetav0</code></span></div>
      <div class="card">${metaHtml}</div>
    </section>

    <section class="block">
      <div class="section-head"><h2 class="sec">Rebuild proof log</h2>${receipt ? `<span class="badge ${buildStatusCls}">status: ${esc(receipt.status)}</span>` : `<span class="badge neutral">no bundled receipt</span>`}</div>
      <div class="card">${rebuildBlock}</div>
    </section>

    <section class="block">
      <div class="section-head"><h2 class="sec">Attestation history</h2><span class="muted" style="font-size:.82rem">${history.length} record${history.length === 1 ? "" : "s"} on-chain</span></div>
      <div class="card"><ul class="timeline">${timeline}</ul></div>
    </section>

    ${(known || ext)?.description ? `<section class="block"><div class="boundary"><h3>About this contract</h3><p>${esc((known || ext).description)}</p></div></section>` : ""}
  </div>`;
}

// ---------------------------------------------------------------------------
// router / boot
// ---------------------------------------------------------------------------

let renderToken = 0;
async function route() {
  const token = ++renderToken;
  const h = location.hash || "#/";
  if (h.startsWith("#/c/")) {
    await renderContract(decodeURIComponent(h.slice(4)));
  } else if (h === "" || h === "#/" || h === "#") {
    await renderHome();
  } else if (h.startsWith("#how")) {
    await renderHome();
    requestAnimationFrame(() => document.getElementById("how")?.scrollIntoView());
  } else {
    await renderHome();
  }
  if (token !== renderToken) return;
  window.scrollTo(0, 0);
}

document.addEventListener("click", async (ev) => {
  const t = ev.target.closest("[data-copy]");
  if (t) {
    const text = t.getAttribute("data-copy");
    try {
      await navigator.clipboard.writeText(text);
      const old = t.textContent;
      t.textContent = "copied ✓";
      setTimeout(() => (t.textContent = old), 1200);
    } catch {
      /* clipboard may be blocked; ignore */
    }
  }
});

const FALLBACK_CFG = {
  network: "testnet",
  rpc_url: "https://soroban-testnet.stellar.org",
  registry_id: "",
  github: "https://github.com/xuy227606-star/sourceproof",
  explorer: "https://stellar.expert/explorer/testnet",
  contracts: [],
};

async function boot() {
  state.cfg = await fetch("./data/registry.json")
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null) || FALLBACK_CFG;
  if (!state.cfg.registry_id) state.cfg = { ...FALLBACK_CFG, ...state.cfg };
  state.snapshot = await fetch("./data/snapshot.json")
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  const gh = $("#nav-github");
  const foot = $("#foot-github");
  if (gh) gh.href = state.cfg.github;
  if (foot) foot.href = state.cfg.github;
  window.addEventListener("hashchange", route);
  route();
}

boot();
