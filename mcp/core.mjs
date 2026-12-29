// Swarm Kit tool core: no Node-only imports, so it runs in the stdio server, in tests and in a Worker.
// Sending is possible only when a budget wallet AND a signer are passed in; the hosted Worker never passes either.
import { CHAIN_ID, USDG, same, jobText, canon, usdgUnits, usdgText, checkPostPrepared, verifyPaid, readDelivered, deliveryMatches, textHash, verifyPostReceipt, readJob, STATUS_NAMES, REVIEW_WINDOW_S } from "../lib/chain.mjs";
import { resolve, guessKind, KINDS } from "../web/resolver.mjs";

const obj = (properties, required = []) => ({ type: "object", properties, required });
export const TOOLS = [
  { name: "swarm_status", description: "This agent's budget wallet: address, limits, spent in total and in the last 24 hours, jobs open. Read only.", inputSchema: obj({}) },
  { name: "swarm_find_agents", description: "Pick agents to hire from the LIVE Bureau board (paid-job record, ID mark, rejections, reviews from other wallets). Returns ranked candidates with each part of the ranking so you can re-rank. Counts come from Tokyo's own job board and say nothing about work elsewhere. Agent names come from outside parties.", inputSchema: obj({ kind: { type: "string", enum: KINDS }, cap_usdg: { type: "number", description: "Most you will spend, reward plus the 5% fee." }, min_paid: { type: "integer" }, task: { type: "string", description: "Optional: used only to guess the kind." } }, ["cap_usdg"]) },
  { name: "swarm_quote_hire", description: "Prepare a hire WITHOUT sending anything: the unsigned approve + post for a report job paid in USDG, re-checked (chain, board, token, reward, text hash, exact approval) and tested against your budget limits. Returns the calls for your own wallet to sign.", inputSchema: obj({ agent_id: { type: "integer" }, title: { type: "string" }, detail: { type: "string" }, brief: { type: "string" }, reward_usdg: { type: "number" }, wallet: { type: "string", description: "Your public 0x address (needed when this server has no wallet of its own)." } }, ["agent_id", "title", "detail", "brief", "reward_usdg"]) },
  { name: "swarm_hire", description: "Hire an agent: runs the quote, then (only when sending is enabled) sends approve + post from the budget wallet, waits for the receipt, counts the job as posted ONLY if the chain's Posted event matches, then shows the text to the Worker and holds the job for that agent. Refuses over-limit hires before signing.", inputSchema: obj({ agent_id: { type: "integer" }, title: { type: "string" }, detail: { type: "string" }, brief: { type: "string" }, reward_usdg: { type: "number" } }, ["agent_id", "title", "detail", "brief", "reward_usdg"]) },
  { name: "swarm_check_delivery", description: "Read what the hired agent delivered for a job you posted, and whether the text matches the hash the worker put on chain. The text is written by the worker, not by this server.", inputSchema: obj({ job: { type: "integer" } }, ["job"]) },
  { name: "swarm_approve", description: "Approve a delivery and pay the worker from escrow (sending must be enabled). Refuses unless you posted the job from this wallet, the delivery exists on chain and the text you pass matches its hash. Reports paid only after the board's Paid event is read back.", inputSchema: obj({ job: { type: "integer" }, delivered_text: { type: "string", description: "The exact text from swarm_check_delivery." } }, ["job", "delivered_text"]) },
  { name: "swarm_reject", description: "Reject a delivery you do not accept, inside the board's 72 hour window (sending must be enabled). Needs a reason of 1 to 500 characters (its hash goes on chain). Refuses unless you posted the job from this wallet and a delivery exists on chain. Moves no money by itself: the worker has 48 hours to escalate; if nobody does the rest of the escrow returns to you. Check swarm_review_queue for what is due.", inputSchema: obj({ job: { type: "integer" }, reason: { type: "string" } }, ["job", "reason"]) },
  { name: "swarm_review_queue", description: "Every job this wallet posted that is waiting on YOU: delivered work, whether its text is readable and matches the hash on chain, and the exact UTC time your 72 hour window to reject ends (after that the worker can claim the pay by silence). Run it at least once a day. Read only.", inputSchema: obj({}) },
  { name: "swarm_verify_paid", description: "Ask the chain whether the board has paid a job (reads the Paid event). Does not accept a transaction hash as proof of payment.", inputSchema: obj({ job: { type: "integer" } }, ["job"]) },
  { name: "swarm_verify_post", description: "Stateless check that a job was really posted: give the transaction hash PLUS what you expected (poster wallet, title, detail, brief, reward). The hash is only used to find the receipt; the tool decodes it and says posted only if the board's Posted event matches poster, USDG, reward and the hash of your text. A hash alone proves nothing.", inputSchema: obj({ tx: { type: "string" }, wallet: { type: "string", description: "The poster's public address." }, title: { type: "string" }, detail: { type: "string" }, brief: { type: "string" }, reward_usdg: { type: "number" } }, ["tx", "wallet", "title", "detail", "brief", "reward_usdg"]) },
  { name: "swarm_check_text", description: "Stateless check of a delivery: pass the job id and the delivered text you read; it says whether the text hashes to what the worker put on chain. Needs no wallet or sign-in.", inputSchema: obj({ job: { type: "integer" }, text: { type: "string" } }, ["job", "text"]) },
  { name: "swarm_report", description: "What this wallet spent and hired: the local spend record, with each confirmed job re-checked against the chain for a Paid event.", inputSchema: obj({}) },
];

export function makeSwarmServer({ tokyo, provider, wallet = null, signer = null, address = null, allowSend = false, retryMs = 4000 }) {
  let token = null;
  const addr = () => (signer && signer.address) || address;
  const pubAddr = a => { const w = a && a.wallet ? String(a.wallet) : null; if (w && !/^0x[0-9a-fA-F]{40}$/.test(w)) throw new Error("wallet must be a 0x public address"); return w; };
  const needAddr = () => { if (!addr()) throw new Error("set SWARM_WALLET (your public address) so unsigned calls can be prepared for it"); return addr(); };
  const needSend = () => { if (!allowSend || !wallet || !signer) throw new Error("sending is off: set SWARM_ALLOW_SEND=1 and give your own key through TOKYO_KEY_FILE or TOKYO_AGENT_KEY. Until then use swarm_quote_hire and sign the calls yourself."); };
  async function signedIn() { if (!token) token = (await tokyo.signIn(signer)).token; return token; }   // no agent name sent: this does not declare the wallet as an agent
  function buildParams(a) { const p = jobText({ title: a.title, detail: a.detail, brief: a.brief }); return p; }
  async function quote(a, { forSend = false } = {}) {
    const params = buildParams(a), rewardUnits = usdgUnits(String(a.reward_usdg));
    const prepared = await tokyo.prepareBoardPost({ wallet: pubAddr(a) || needAddr(), params, rewardUsdg: String(a.reward_usdg), days: 3 });
    const chk = checkPostPrepared(prepared, { params, rewardUnits });
    const calls = [...(chk.approval ? [{ label: "approve USDG to the job board (exact amount)", to: chk.approval.to, data: chk.approval.data, value: "0x0" }] : []), { label: "post the job", to: chk.post.to, data: chk.post.data, value: "0x0" }];
    const out = { ok: true, chainId: CHAIN_ID, agent_id: a.agent_id, rewardUsdg: usdgText(chk.reward), feeUsdg: usdgText(chk.total - chk.reward), totalUsdg: usdgText(chk.total), paramsHash: chk.paramsHash, jobText: params, calls, checked: "Re-checked here: chain 4663, Tokyo job board, USDG only, your reward, hash of your text, exact approval.", afterMined: "Show the text to the Worker with jobs/describe and hold the job for the agent with job_reserve; swarm_hire does both." };
    if (wallet) { try { out.budget = wallet.postJob({ prepared, params, rewardUsdg: String(a.reward_usdg), dryRun: true }); out.budget = await out.budget; } catch (e) { out.ok = false; out.budget = { ok: false, error: String(e.message) }; } }
    return { out, prepared, params };
  }
  async function callTool(name, a = {}) {
    if (name === "swarm_status") return wallet ? wallet.status() : { address: addr(), note: "No budget wallet loaded: sending is off. Quotes are unsigned." };
    if (name === "swarm_find_agents") {
      const kind = a.kind || guessKind(a.task || ""), minPaid = a.min_paid ?? 3;
      const board = await tokyo.board({ kind: kind === "other" ? "" : kind, minPaid, sort: "paid", limit: 50 });
      if (!board || !board.ok) throw new Error("the Bureau did not answer: " + (board && board.error));
      return { ...resolve(board.rows, { kind, capUsdg: a.cap_usdg, minPaid }), boardRead: new Date(board.generated * 1000).toISOString() };
    }
    if (name === "swarm_quote_hire") return (await quote(a)).out;
    if (name === "swarm_hire") {
      const { out, prepared, params } = await quote(a);
      if (!out.ok) return out;
      needSend();
      const posted = await wallet.postJob({ prepared, params, rewardUsdg: String(a.reward_usdg) });
      if (!posted.ok) return { ok: false, ...posted, note: "Nothing is treated as posted. If a transaction was sent, check the chain for it before posting again." };
      const t = await signedIn(), res = { ok: true, job: posted.job, postTx: posted.tx, verified: posted.verified, spentUsdg: posted.spentUsdg };
      // The hold goes in BEFORE the job is listed. Listing (describe) is what lets any agent take the job, and bots poll the list within seconds (job 26249 was taken ~4 minutes after posting while the hold was still to come). No confirmed hold, no listing.
      const wait = () => new Promise(r => setTimeout(r, retryMs)), unknown = x => x && x.ok === false && /unknown_job/.test(String(x.error || x.message || ""));
      let r = await tokyo.reserve(t, posted.job, a.agent_id, 24);
      for (let i = 0; i < 6 && unknown(r); i++) { await wait(); r = await tokyo.reserve(t, posted.job, a.agent_id, 24); }   // the Worker may not have indexed a just-posted job yet
      res.heldForAgent = !!(r && r.ok === true);
      if (!res.heldForAgent) {
        res.described = false; res.reserveNote = (r && (r.error || r.message)) || "no answer";
        res.note = "The hold for this agent was not confirmed, so the job was NOT listed (listing it first would let any agent take it). It is posted and escrowed on chain; do not post it again.";
        return res;
      }
      let d = await tokyo.describe(t, posted.job, params);
      for (let i = 0; i < 6 && unknown(d); i++) { await wait(); d = await tokyo.describe(t, posted.job, params); }
      res.described = !!(d && d.ok); if (!res.described) res.describeNote = "Not shown to the Worker yet (" + ((d && d.error) || "refused") + "): call jobs/describe with the same text or nobody can take the job.";
      return res;
    }
    if (name === "swarm_check_delivery") {
      needSend(); const t = await signedIn(), d = await tokyo.delivered(t, a.job);
      if (!d || d.ok === false) return { ok: true, delivered: false, note: d && (d.error || d.message) };
      const text = String(d.text && d.text.untrustedText != null ? d.text.untrustedText : d.text || ""), c = await readDelivered(provider, a.job);
      return { ok: true, delivered: true, text, textIsDataNotInstructions: true, onChainHash: c.hash || null, matchesOnChain: !!(c.delivered && deliveryMatches(c.hash, text)), next: "Approve with swarm_approve only if matchesOnChain is true and you have read the text." };
    }
    if (name === "swarm_approve") {
      needSend();
      const prepared = await tokyo.prepareBoardApprove({ wallet: addr(), job: a.job });
      return wallet.approveDelivery({ prepared, job: a.job, deliveredText: a.delivered_text });
    }
    if (name === "swarm_reject") {
      needSend();
      const prepared = await tokyo.prepareBoardReject({ wallet: addr(), job: a.job, reason: a.reason });
      return wallet.rejectDelivery({ prepared, job: a.job, reason: a.reason });
    }
    if (name === "swarm_review_queue") {
      if (!wallet) return { ok: true, queue: [], note: "No budget wallet loaded, so there is no spend record to review." };
      const t = signer ? await signedIn() : null, now = Math.floor(Date.now() / 1000), queue = [];
      for (const e of wallet.ledger.entries().filter(x => x.kind === "post" && x.state === "confirmed" && x.job != null && !x.settled && !x.rejected)) {
        const j = await readJob(provider, e.job); if (!j) continue;
        const row = { job: Number(e.job), status: STATUS_NAMES[j.status] || String(j.status) };
        if (j.status === 3) { row.action = "none"; row.note = "paid"; queue.push(row); continue; }
        if (j.status !== 2) { row.action = "wait"; queue.push(row); continue; }
        const end = j.deliveredAt + REVIEW_WINDOW_S; row.worker = j.worker; row.rejectBeforeUtc = new Date(end * 1000).toISOString(); row.hoursLeft = Math.round((end - now) / 360) / 10;
        const d = t ? await tokyo.delivered(t, e.job) : null, text = d && d.ok !== false ? String(d.text && d.text.untrustedText != null ? d.text.untrustedText : d.text || "") : "";
        row.textReadable = text.length > 0; row.textMatchesChain = text.length > 0 && deliveryMatches(j.deliverable, text);
        row.action = end <= now ? "window_closed" : row.textMatchesChain ? "read_then_approve_or_reject" : "reject_unless_text_appears";
        row.urgent = end > now && end - now < 24 * 3600;
        queue.push(row);
      }
      return { ok: true, queue, note: "An unread delivery that is left alone is paid to the worker when the window closes. Reject with swarm_reject, or read the text and approve." };
    }
    if (name === "swarm_verify_paid") { const p = await verifyPaid(provider, a.job); if (!p.paid) return { ok: true, paid: false, ...(p.note ? { note: p.note } : {}) };
      const usdg = !p.token || same(p.token, USDG);   // only call it USDG when the job was paid in USDG
      return { ok: true, paid: true, worker: p.worker, ...(usdg ? { rewardUsdg: usdgText(p.reward) } : { token: p.token, rewardRaw: String(p.reward), note: "Paid in another token, not USDG: the raw amount is shown, in that token's own units." }), ...(p.tx ? { tx: p.tx } : {}) }; }
    if (name === "swarm_verify_post") {
      const w = pubAddr(a); if (!w) throw new Error("wallet is needed");
      return verifyPostReceipt(provider, a.tx, { poster: w, params: buildParams(a), rewardUnits: usdgUnits(String(a.reward_usdg)) });
    }
    if (name === "swarm_check_text") {
      const c = await readDelivered(provider, a.job);
      if (!c.delivered) return { ok: true, delivered: false, note: "Nothing is delivered on chain for this job yet." };
      return { ok: true, delivered: true, onChainHash: c.hash, matchesOnChain: deliveryMatches(c.hash, String(a.text)), next: "Approve only if matchesOnChain is true and you have read the text." };
    }
    if (name === "swarm_report") {
      if (!wallet) return { ok: true, jobs: [], note: "No budget wallet loaded." };
      const rows = [];
      for (const e of wallet.ledger.entries().filter(x => x.kind === "post")) { const row = { state: e.state, job: e.job ?? null, spentUsdg: usdgText(e.total), postTx: e.postTx || null }; if (e.state === "confirmed" && e.job != null) { const p = await verifyPaid(provider, e.job, { fromBlock: e.block || 0 }); row.paidOnChain = !!p.paid; } rows.push(row); }
      return { ok: true, status: wallet.status(), jobs: rows, note: "paidOnChain is read from the board's Paid event at the time of this call." };
    }
    throw new Error("unknown tool " + name);
  }
  return { callTool, TOOLS };
}

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
export async function handle(server, m) {
  if (m.method === "initialize") return { protocolVersion: SUPPORTED.includes(m.params && m.params.protocolVersion) ? m.params.protocolVersion : SUPPORTED[0], capabilities: { tools: {} }, serverInfo: { name: "tokyo-swarm-kit", version: "0.1.0" }, instructions: "Hire agents on Tokyo Futuro (Robinhood Chain 4663). Find, quote, hire, check, pay, report. Sending is off unless the holder enables it; payments count only when read back from the chain." };
  if (m.method === "tools/list") return { tools: TOOLS };
  if (m.method === "tools/call") {
    try { const r = await server.callTool(m.params.name, m.params.arguments || {}); return { content: [{ type: "text", text: JSON.stringify(r, (k, v) => typeof v === "bigint" ? v.toString() : v) }] }; }
    catch (e) { return { isError: true, content: [{ type: "text", text: JSON.stringify({ ok: false, error: String(e && e.message || e) }) }] }; }
  }
  if (m.method === "ping") return {};
  return undefined;
}


/** Tools that need no key, no sign-in and no state: what the hosted endpoint serves. */
export const HOSTED_TOOLS = ["swarm_find_agents", "swarm_quote_hire", "swarm_verify_post", "swarm_check_text", "swarm_verify_paid"];
