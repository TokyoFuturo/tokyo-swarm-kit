// Budget wallet (Swarm Kit part 1). A thin guard around a signer the HOLDER supplies.
//   - The key stays with the holder: this module never reads a key file, never logs a key, never stores one. You hand it an ethers Signer.
//   - Spending limits are enforced HERE, on the client, before anything is signed: per job, per rolling 24 hours, and a lifetime total.
//   - It can only sign four things: USDG approve to the Tokyo job board (exact amount), board.post (report job, USDG), board.approve(job) and board.reject(job, reason) for a job it posted,
//     and nothing else. Every call is decoded and compared with what was asked for before signing (lib/chain.mjs).
//   - A post counts as spent only after a receipt shows the matching Posted event. The hash is never taken from anyone else's say-so.
//   - Honest limit: this is a client-side guard. The hard limit is how much USDG the owner puts in the wallet. Fund the wallet with the budget, not more.
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { BOARD, USDG, same, usdgUnits, usdgText, totalWithFee, checkPostPrepared, checkApprovePrepared, checkRejectPrepared, readJob, verifyPostReceipt, verifyPaid, readDelivered, deliveryMatches } from "../lib/chain.mjs";

const DAY = 86400_000;
export function parsePolicy(p = {}) {
  const per = usdgUnits(p.perJobUsdg ?? "5"), day = usdgUnits(p.perDayUsdg ?? "20"), total = usdgUnits(p.totalUsdg ?? "50");
  if (per <= 0n || day <= 0n || total <= 0n) throw new Error("limits must be above zero");
  if (per > day || day > total) throw new Error("expected perJob <= perDay <= total");
  return { per, day, total, maxOpenJobs: Math.max(1, Math.floor(Number(p.maxOpenJobs ?? 5))), allowedWorkers: p.allowedWorkers ? p.allowedWorkers.map(String) : null };
}

/** Where the spend record lives. Memory by default; a JSON file path if you give one. It holds amounts and tx hashes, never keys. */
export function makeLedger(path = null) {
  let data = { v: 1, entries: [] };
  if (path && existsSync(path)) { try { data = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error("ledger file is not valid JSON; refusing to start with a spend record we cannot read"); } }
  const save = () => { if (!path) return; const tmp = path + ".tmp"; writeFileSync(tmp, JSON.stringify(data, (k, v) => typeof v === "bigint" ? v.toString() + "n" : v, 1)); renameSync(tmp, path); };
  const rev = (k, v) => typeof v === "string" && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v;
  if (path) data = JSON.parse(JSON.stringify(data), rev);
  return {
    entries: () => data.entries,
    add: e => { data.entries.push(e); save(); return e; },
    update: (id, patch) => { const e = data.entries.find(x => x.id === id); Object.assign(e, patch); save(); return e; },
  };
}

export function createBudgetWallet({ signer, provider, policy, ledger = makeLedger(), now = () => Date.now(), waitMs = 2000, waitTries = 60, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  if (!signer || typeof signer.sendTransaction !== "function") throw new Error("pass an ethers Signer you control (the key stays with you)");
  if (!provider) throw new Error("pass a provider for receipt reads");
  const pol = parsePolicy(policy);
  let n = 0; const newId = () => `${now()}-${++n}`;
  const counted = e => e.state === "reserved" || e.state === "confirmed" || e.state === "unknown";   // unknown = sent but receipt not read: keep it counted until resolved

  function spent(since = 0) { return ledger.entries().filter(e => e.kind === "post" && counted(e) && e.at >= since).reduce((s, e) => s + BigInt(e.total), 0n); }
  function openJobs() { return ledger.entries().filter(e => e.kind === "post" && e.state === "confirmed" && e.job != null && !e.settled).length; }
  const status = () => {
    const t = spent(), d = spent(now() - DAY);
    return { address: signer.address || null, limits: { perJobUsdg: usdgText(pol.per), perDayUsdg: usdgText(pol.day), totalUsdg: usdgText(pol.total), maxOpenJobs: pol.maxOpenJobs },
      spentTotalUsdg: usdgText(t), spentLast24hUsdg: usdgText(d), leftTotalUsdg: usdgText(pol.total - t), leftTodayUsdg: usdgText(pol.day - d < pol.total - t ? pol.day - d : pol.total - t), openJobs: openJobs() };
  };

  /** Pure policy check for a job of `rewardUnits` (reward; the 5% fee is added). Throws "OVER LIMIT: ..." */
  function checkLimits(rewardUnits, workerWallet = null) {
    const reward = BigInt(rewardUnits), total = totalWithFee(reward);
    if (reward <= 0n) throw new Error("OVER LIMIT: reward must be above zero");
    if (total > pol.per) throw new Error(`OVER LIMIT: ${usdgText(total)} USDG (reward plus fee) is above the per-job limit of ${usdgText(pol.per)}`);
    if (spent(now() - DAY) + total > pol.day) throw new Error(`OVER LIMIT: this would pass the 24-hour limit of ${usdgText(pol.day)} USDG`);
    if (spent() + total > pol.total) throw new Error(`OVER LIMIT: this would pass the total limit of ${usdgText(pol.total)} USDG`);
    if (openJobs() >= pol.maxOpenJobs) throw new Error(`OVER LIMIT: ${pol.maxOpenJobs} jobs are already open`);
    if (pol.allowedWorkers && workerWallet && !pol.allowedWorkers.some(w => same(w, workerWallet))) throw new Error("OVER LIMIT: that worker is not on the allowed list");
    return total;
  }

  async function waitReceipt(hash) {
    for (let i = 0; i < waitTries; i++) { const r = await provider.getTransactionReceipt(hash); if (r) return r; await sleep(waitMs); }
    return null;
  }

  /**
   * Post a job. `prepared` is the unsigned prepare_board_post answer from the Tokyo Worker; `params` and `rewardUsdg` are what the caller asked for.
   * Order: decode and compare -> limits -> reserve in the ledger -> send approve (if needed) -> send post -> read the receipt -> confirm only if the Posted event matches.
   * dryRun: runs every check and reserves nothing, sends nothing.
   */
  async function postJob({ prepared, params, rewardUsdg, dryRun = false }) {
    const rewardUnits = usdgUnits(rewardUsdg);
    const chk = checkPostPrepared(prepared, { params, rewardUnits, maxUnits: pol.per });
    const total = checkLimits(rewardUnits);
    if (dryRun) return { ok: true, dryRun: true, wouldSpendUsdg: usdgText(total), approvalNeeded: !!chk.approval, paramsHash: chk.paramsHash };
    const poster = signer.address || await signer.getAddress();
    const entry = ledger.add({ id: newId(), kind: "post", state: "reserved", at: now(), total, reward: rewardUnits, paramsHash: chk.paramsHash, txs: [] });
    let phase = "approve";
    try {
      if (chk.approval) {
        const a = await signer.sendTransaction({ to: chk.approval.to, data: chk.approval.data, value: 0n });
        ledger.update(entry.id, { txs: [...entry.txs, a.hash] });
        const ar = await waitReceipt(a.hash);
        if (!ar || Number(ar.status) !== 1) { ledger.update(entry.id, { state: ar ? "failed" : "unknown", note: ar ? "approval reverted" : "approval receipt not read" }); return { ok: false, error: ar ? "approval_reverted" : "approval_unconfirmed", entry: entry.id }; }
      }
      phase = "post";
      const s = await signer.sendTransaction({ to: chk.post.to, data: chk.post.data, value: 0n });
      ledger.update(entry.id, { txs: [...entry.txs, s.hash], postTx: s.hash });
      const rc = await waitReceipt(s.hash);
      if (!rc) { ledger.update(entry.id, { state: "unknown", note: "post sent, receipt not read: still counted against the budget" }); return { ok: false, error: "post_unconfirmed", tx: s.hash, entry: entry.id, note: "Do not post again. Check the chain for this hash before doing anything else; the amount stays counted until you resolve it." }; }
      const v = await verifyPostReceipt(provider, s.hash, { poster, params, rewardUnits });
      if (!v.ok) { ledger.update(entry.id, { state: Number(rc.status) === 1 ? "unknown" : "failed", note: v.error }); return { ok: false, error: v.error, tx: s.hash, entry: entry.id }; }
      ledger.update(entry.id, { state: "confirmed", job: v.job, block: v.block });
      return { ok: true, job: v.job, tx: s.hash, spentUsdg: usdgText(total), entry: entry.id, verified: "Posted event read from the receipt: poster, token, reward and text hash match" };
    } catch (e) {
      // sendTransaction can throw after the node accepted the post, so an error while sending the post is "unknown" (still counted), never a refund.
      // An error before the post (the approve step) moved no escrow, so it is released.
      ledger.update(entry.id, { state: phase === "post" ? "unknown" : "failed", note: String(e && e.message || e).slice(0, 200) });
      throw e;
    }
  }

  /** Reservation of a job to a worker is a Worker call (job_reserve); it moves no money, so it is not guarded here. */

  /**
   * Approve a delivered job, which releases the escrow to the worker. Only for a job THIS wallet posted (it is in the ledger),
   * and only when the text we show matches the hash the worker delivered on chain. Costs nothing new: the money was counted at post time.
   */
  async function approveDelivery({ prepared, job, deliveredText }) {
    const mine = ledger.entries().find(e => e.kind === "post" && e.state === "confirmed" && Number(e.job) === Number(job));
    if (!mine) throw new Error("REFUSED: this wallet did not post that job (not in the ledger)");
    const d = await readDelivered(provider, job, { fromBlock: mine.block || 0 });
    if (!d.delivered) throw new Error("REFUSED: nothing is delivered on chain for that job yet");
    if (typeof deliveredText !== "string" || !deliveryMatches(d.hash, deliveredText)) throw new Error("REFUSED: the text you read does not match the hash the worker delivered on chain");
    const chk = checkApprovePrepared(prepared, { job });
    const t = await signer.sendTransaction({ to: chk.to, data: chk.data, value: 0n });
    const rc = await waitReceipt(t.hash);
    if (!rc || Number(rc.status) !== 1) return { ok: false, error: rc ? "approve_reverted" : "approve_unconfirmed", tx: t.hash };
    const paid = await verifyPaid(provider, job, { fromBlock: mine.block || 0 });
    if (!paid.paid) return { ok: false, error: "no_paid_event", tx: t.hash, note: "The approval was mined but the board shows no Paid event for this job. Not treated as paid." };
    ledger.update(mine.id, { settled: true, paidTx: paid.tx, worker: paid.worker });
    return { ok: true, job: Number(job), paid: true, worker: paid.worker, rewardUsdg: usdgText(paid.reward), tx: t.hash, verified: "Paid event read from the chain" };
  }

  /**
   * Reject a delivered job this wallet posted, inside the board's 72 h window. A reason is required (its hash goes on chain). Moves no money by itself:
   * the worker then has 48 h to escalate; if nobody does, the board closes it and returns the rest to the poster. Same checks as approve:
   * the job is in our ledger, a delivery exists on chain, and the prepared call is exactly reject(job, keccak256(reason)) to the Tokyo board.
   */
  async function rejectDelivery({ prepared, job, reason }) {
    const mine = ledger.entries().find(e => e.kind === "post" && e.state === "confirmed" && Number(e.job) === Number(job));
    if (!mine) throw new Error("REFUSED: this wallet did not post that job (not in the ledger)");
    if (typeof reason !== "string" || reason.trim().length < 1 || reason.length > 500) throw new Error("REFUSED: give a reason of 1 to 500 characters");
    const d = await readDelivered(provider, job, { fromBlock: mine.block || 0 });
    if (!d.delivered) throw new Error("REFUSED: nothing is delivered on chain for that job, so there is nothing to reject");
    const chk = checkRejectPrepared(prepared, { job, reason });
    const t = await signer.sendTransaction({ to: chk.to, data: chk.data, value: 0n });
    const rc = await waitReceipt(t.hash);
    if (!rc || Number(rc.status) !== 1) return { ok: false, error: rc ? "reject_reverted" : "reject_unconfirmed", tx: t.hash };
    const j = typeof provider.call === "function" ? await readJob(provider, job) : null;
    if (j && j.status !== 7) return { ok: false, error: "not_reject_pending", status: j.status, tx: t.hash, note: "The transaction was mined but the board does not show the job as rejected. Not treated as rejected." };
    ledger.update(mine.id, { rejected: true, rejectTx: t.hash, rejectReason: reason.slice(0, 200) });
    return { ok: true, job: Number(job), rejected: true, tx: t.hash, verified: "job status read from the chain: reject pending", next: "The worker has 48 hours to escalate. If nobody does, anyone can settle it and the rest of the escrow returns to you." };
  }

  return { status, checkLimits, postJob, approveDelivery, rejectDelivery, ledger };
}
