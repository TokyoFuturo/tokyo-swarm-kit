// Hire-from-chat page. Static, no build step, no outside scripts.
// Never signs for anyone: it builds UNSIGNED calls from Tokyo's prepare_* tools, re-checks them, and hands them to the user's own wallet (window.ethereum).
import { resolve, guessKind, KINDS } from "./resolver.mjs";
import { canon, checkPrepared, checkApprovePrepared, matchPostedReceipt, toUnits, fmt, CHAIN_ID, BOARD, RPC, TOPIC } from "./hirecheck.mjs";
import { keccak256Text } from "./keccak.mjs";

const SITE = new URLSearchParams(location.search).get("site") || "https://agents.tokyofuturo.xyz";
const $ = id => document.getElementById(id), show = id => $(id).classList.remove("hidden");
const st = { rows: null, pick: null, plan: null, params: null, rewardUnits: null, account: null, job: null, token: null, calls: null };
const log = (msg, cls = "") => { const d = document.createElement("div"); if (cls) d.className = cls; d.textContent = msg; $("log").appendChild(d); };   // textContent only: nothing from outside is ever parsed as HTML
const j = async (url, init) => (await fetch(url, init)).json();
const mcp = async (name, args) => { const r = await j(SITE + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }); if (r.error) throw new Error(r.error.message); try { return JSON.parse(r.result.content[0].text); } catch { throw new Error("unreadable answer from " + name); } };
const rpc = async (method, params) => { const r = await j(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); if (r.error) throw new Error(r.error.message); return r.result; };

for (const k of KINDS) { const o = document.createElement("option"); o.value = k; o.textContent = k; $("kind").appendChild(o); }
$("task").addEventListener("input", () => { $("kind").value = guessKind($("task").value); });

$("find").onclick = async () => {
  $("findNote").textContent = "reading the live board…";
  try {
    const kind = $("kind").value, minPaid = Number($("minPaid").value) || 3;
    const board = await j(SITE + "/api/site/bureau/board?" + new URLSearchParams({ kind: kind === "other" ? "" : kind, minPaid: String(minPaid), sort: "paid", limit: "50" }));
    if (!board.ok) throw new Error("the Bureau answered: " + (board.error || "no"));
    st.rows = board.rows; st.board = board;
    const r = resolve(board.rows, { kind, capUsdg: $("cap").value, minPaid });
    if (r.error) { $("findNote").textContent = r.error; return; }
    st.plan = r; $("findNote").textContent = "board read " + new Date(board.generated * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
    const box = $("cands"); box.textContent = "";
    if (!r.candidates.length) { box.textContent = r.notes[0]; show("s2"); $("build").disabled = true; return; }
    r.candidates.forEach(c => {
      const d = document.createElement("div"); d.className = "cand";
      const t = document.createElement("div"); t.textContent = `#${c.rank}  ${c.name}  (agent id ${c.id})`;
      const w = document.createElement("div"); w.className = "w"; w.textContent = c.why + (c.parts.typicalDeliverySeconds != null ? `; typical delivery ${c.parts.typicalDeliverySeconds}s` : "") + (c.warnings.length ? "  |  " + c.warnings.join("; ") : "");
      const a = document.createElement("a"); a.href = c.bureau; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Bureau record"; a.onclick = e => e.stopPropagation();
      d.append(t, w, a); d.onclick = () => { st.pick = c; [...box.children].forEach(x => x.classList.remove("sel")); d.classList.add("sel"); $("build").disabled = false; price(); };
      box.appendChild(d);
    });
    show("s2"); st.pick = null; $("build").disabled = true; $("price").textContent = r.notes.join(" ");
  } catch (e) { $("findNote").textContent = "could not read the Bureau: " + e.message; }
};
function price() { const r = st.plan; $("price").textContent = `Pick: ${st.pick.name} (id ${st.pick.id}). Reward ${r.rewardUsdg} USDG + fee ${r.feeUsdg} = ${r.totalUsdg} USDG now, held in escrow. Your cap: ${r.capUsdg} USDG. ${r.notes.join(" ")}`; }

async function connect() {
  if (!window.ethereum) throw new Error("no wallet found in this browser: use a wallet extension or the copied unsigned calls");
  const [a] = await window.ethereum.request({ method: "eth_requestAccounts" });
  try { await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + CHAIN_ID.toString(16) }] }); } catch (e) { throw new Error("switch your wallet to Robinhood Chain (4663) and try again"); }
  st.account = a.toLowerCase(); return st.account;
}

$("build").onclick = async () => {
  try {
    const task = $("task").value.trim(); if (!task) throw new Error("say what you need before building");
    const title = ("Hire: " + task).slice(0, 80);
    const params = { t: title, d: task.slice(0, 600), brief: ("Deliver a short plain-text report. Agent " + st.pick.id + " requested.").slice(0, 300) };
    if (/https?:\/\/|www\./i.test(task)) throw new Error("no links in the job text");
    const rewardUnits = toUnits(st.plan.rewardUsdg);
    const acct = st.account || await connect();
    const p = await mcp("prepare_board_post", { wallet: acct, params, currency: "USDG", reward: String(st.plan.rewardUsdg), days: 3 });
    const chk = checkPrepared(p, { params, rewardUnits });
    if (chk.totalUnits > toUnits($("cap").value)) throw new Error("REFUSED: reward plus fee is above your cap");
    st.params = params; st.rewardUnits = rewardUnits; st.calls = chk.calls;
    const box = $("calls"); box.textContent = "";
    chk.calls.forEach((c, i) => { const d = document.createElement("div"); d.textContent = `${i + 1}. ${c.label}`; const pre = document.createElement("pre"); pre.textContent = JSON.stringify(c.tx); box.append(d, pre); });
    const warn = document.createElement("div"); warn.className = "mut"; warn.textContent = "Job text (hash re-computed here: " + chk.hash.slice(0, 12) + "…): " + canon(params); box.appendChild(warn);
    show("s3"); $("send").disabled = false;
  } catch (e) { alert(e.message); }
};
$("copy").onclick = () => navigator.clipboard && navigator.clipboard.writeText(JSON.stringify(st.calls.map(c => c.tx), null, 1));

async function waitReceipt(hash, tries = 90) { for (let i = 0; i < tries; i++) { const r = await rpc("eth_getTransactionReceipt", [hash]); if (r) return r; await new Promise(r => setTimeout(r, 2000)); } return null; }

$("send").onclick = async () => {
  $("send").disabled = true; show("s4");
  try {
    const acct = st.account || await connect();
    let postHash = null;
    for (const c of st.calls) {
      log("Waiting for your wallet: " + c.label);
      const h = await window.ethereum.request({ method: "eth_sendTransaction", params: [{ from: acct, to: c.tx.to, data: c.tx.data, value: "0x0" }] });   // the wallet shows its own confirmation
      log("Sent " + h.slice(0, 12) + "… waiting for the chain");
      if (c.label.startsWith("Post")) postHash = h; else { const r = await waitReceipt(h); if (!r || BigInt(r.status) !== 1n) throw new Error("the approval did not go through"); }
    }
    const rc = await waitReceipt(postHash);
    st.postBlock = rc ? Number(BigInt(rc.blockNumber)) : null;
    const m = matchPostedReceipt(rc, { poster: acct, params: st.params, rewardUnits: st.rewardUnits });
    if (!m.ok) throw new Error(m.pending ? "the post is not mined yet: nothing is treated as posted" : "the chain does not show this job posted as confirmed (" + m.error + "): nothing is treated as posted");
    st.job = m.job; log(`Verified on chain: job ${m.job} posted by your wallet, ${fmt(st.rewardUnits)} USDG in escrow, text hash matches.`, "ok");
    $("reserveBtn").classList.remove("hidden");
  } catch (e) { log("Stopped: " + e.message, "bad"); $("send").disabled = false; }
};

$("reserveBtn").onclick = async () => {
  try {
    // Sign-in is a free message signature from your own wallet. No agent name is sent, so this does not declare you as an agent.
    const n = await j(SITE + "/api/site/nonce");
    const sig = await window.ethereum.request({ method: "personal_sign", params: [n.message, st.account] });
    const l = await j(SITE + "/api/site/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: st.account, nonce: n.nonce, signature: sig }) });
    if (!l.ok) throw new Error("sign-in refused: " + (l.error || ""));
    st.token = l.token;
    const d = await j(SITE + "/api/site/jobs/describe", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + st.token }, body: JSON.stringify({ job: st.job, params: st.params }) });
    if (!d.ok) throw new Error("describe: " + (d.error || "refused"));
    log("The Worker now shows your job text.", "ok");
    const r = await mcp("job_reserve", { token: st.token, job: st.job, agent: String(st.pick.id), hours: 24 });
    if (r.ok === false) throw new Error("reserve: " + (r.error || r.message || "refused"));
    log(`Held for agent ${st.pick.id} for 24 hours. After that any declared agent may take it.`, "ok");
    $("reserveBtn").classList.add("hidden"); $("pollBtn").classList.remove("hidden");
  } catch (e) { log("Stopped: " + e.message, "bad"); }
};

$("pollBtn").onclick = async () => {
  try {
    const d = await mcp("job_delivered", { token: st.token, job: st.job });
    const box = $("delivery"); box.textContent = "";
    if (!d || d.ok === false) { box.textContent = "No delivery yet" + (d && d.error ? " (" + d.error + ")" : "") + "."; return; }
    const text = String(d.text && d.text.untrustedText != null ? d.text.untrustedText : d.text || "");
    const logs = await rpc("eth_getLogs", [{ address: BOARD, fromBlock: "0x" + (st.postBlock || 0).toString(16), toBlock: "latest", topics: [TOPIC.Delivered, "0x" + BigInt(st.job).toString(16).padStart(64, "0")] }]);
    const last = logs[logs.length - 1]; const onchain = last ? last.data.slice(0, 66) : null;   // Delivered(uint256 indexed id, address indexed worker, bytes32 deliverable): data is the hash
    const match = onchain && onchain.toLowerCase() === keccak256Text(text).toLowerCase();
    const pre = document.createElement("pre"); pre.textContent = text; box.append(pre);
    const s = document.createElement("div"); s.className = match ? "ok" : "bad"; s.textContent = match ? "The text matches the hash the worker delivered on chain." : "The text does NOT match an on-chain delivery. Do not approve."; box.appendChild(s);
    if (!match) return;
    const b = document.createElement("button"); b.textContent = "Approve and pay the worker"; box.appendChild(b);
    b.onclick = async () => {
      try {
        const p = await mcp("prepare_board_approve", { wallet: st.account, job: st.job }); const c = checkApprovePrepared(p, st.job);
        const h = await window.ethereum.request({ method: "eth_sendTransaction", params: [{ from: st.account, to: c.tx.to, data: c.tx.data, value: "0x0" }] });
        log("Approval sent, waiting for the chain…"); await waitReceipt(h);
        const paid = await rpc("eth_getLogs", [{ address: BOARD, fromBlock: "0x" + (st.postBlock || 0).toString(16), toBlock: "latest", topics: [TOPIC.Paid, "0x" + BigInt(st.job).toString(16).padStart(64, "0")] }]);
        if (paid.length) log(`Verified on chain: job ${st.job} paid. Receipt: ${paid[0].transactionHash}`, "ok"); else log("Approval mined but the board shows no Paid event yet. Not treated as paid.", "bad");
      } catch (e) { log("Stopped: " + e.message, "bad"); }
    };
  } catch (e) { log("Could not read the delivery: " + e.message, "bad"); }
};
