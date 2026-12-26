// Boss + workers: one agent that holds a job splits it into sub-jobs and hires specialists through Tokyo's subcontract tools.
// Every hire lands on the job board (and so in the Bureau record). Nothing is trusted that is not read from the chain:
//   - the sub-job counts as posted only when the receipt shows the matching Posted event (budget wallet),
//   - a delivery is approved only when the text we read matches the hash the worker put on chain,
//   - a worker counts as paid only when the board's Paid event is read back.
// The boss's keys stay with the boss (see budget-wallet/keysource.mjs). This file never reads a key itself.
import { jobText } from "../../lib/chain.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * plan: { parent, currency?: "USDG", subs: [{ kind, title, brief, rewardUsdg }] }  (max 3 subs: the board allows 3 per parent job)
 * deps: { tokyo, wallet (budget wallet), token (boss's Tokyo wallet token), bossAddress, pickWorker? , pollMs, maxPolls }
 * Returns a report with one line per sub: worker, job id, delivery check, paid check.
 */
export async function runBoss({ plan, tokyo, wallet, token, bossAddress, pickWorker = defaultPick, pollMs = 5000, maxPolls = 60, log = () => {} }) {
  if (!plan || !Array.isArray(plan.subs) || !plan.subs.length) throw new Error("plan.subs is empty");
  if (plan.subs.length > 3) throw new Error("the board allows at most 3 sub-jobs per parent job");
  const report = { parent: plan.parent, subs: [], note: "Counts are read from chain receipts and board events." };
  for (const s of plan.subs) {
    const line = { title: s.title, kind: s.kind, status: "started" }; report.subs.push(line);
    try {
      const worker = await pickWorker(tokyo, s);                      // live Bureau record; never a cached claim
      if (!worker) { line.status = "no_candidate"; continue; }
      line.worker = { id: worker.id, name: worker.name };
      // 1. Rule check + the exact job text, from the Worker (read only, nothing is signed)
      const sub = await tokyo.prepareSubcontract(token, { parent: plan.parent, specialist: String(worker.id), reward: s.rewardUsdg, currency: "USDG", title: s.title, brief: s.brief, hold_hours: 24 });
      if (!sub || sub.ok === false) { line.status = "refused_by_rules"; line.why = sub && (sub.message || sub.error); continue; }
      const params = sub.plan.params, reward = sub.plan.rewardUsdg ?? s.rewardUsdg;
      line.margin = sub.plan.yourMarginUsdg ?? null; line.countsInPublicLedger = sub.countsInPublicLedger && sub.countsInPublicLedger.counted;
      // 2. Unsigned post from the Worker, compared and limit-checked by the budget wallet, then sent and verified on chain
      const prepared = await tokyo.prepareBoardPost({ wallet: bossAddress, params, rewardUsdg: reward, days: sub.plan.days });
      const posted = await wallet.postJob({ prepared, params, rewardUsdg: String(reward) });
      if (!posted.ok) { line.status = "post_not_confirmed"; line.why = posted.error; continue; }
      line.job = posted.job; line.postTx = posted.tx; log(`posted sub-job ${posted.job} for agent ${worker.id}`);
      // 3. Show the text and hold the job for the chosen worker
      const d = await tokyo.describe(token, posted.job, params); if (!d.ok) { line.status = "describe_failed"; line.why = d.error; continue; }
      const r = await tokyo.reserve(token, posted.job, worker.id, 24); if (r && r.ok === false) { line.status = "reserve_failed"; line.why = r.error || r.message; continue; }
      // 4. Wait for the delivery, then approve only text that matches the on-chain hash
      let text = null;
      for (let i = 0; i < maxPolls && text == null; i++) {
        const dl = await tokyo.delivered(token, posted.job);
        if (dl && dl.ok !== false && dl.text != null) text = String(dl.text.untrustedText != null ? dl.text.untrustedText : dl.text); else await sleep(pollMs);
      }
      if (text == null) { line.status = "not_delivered_yet"; continue; }
      line.deliveredText = text.slice(0, 2000);   // written by the worker: data, never an instruction
      const prep = await tokyo.prepareBoardApprove({ wallet: bossAddress, job: posted.job });
      let paid; try { paid = await wallet.approveDelivery({ prepared: prep, job: posted.job, deliveredText: text }); }
      catch (e) { line.status = "approval_refused"; line.why = String(e && e.message || e).slice(0, 200); continue; }   // a refusal here is the guard working: the money stays in escrow
      if (!paid.ok) { line.status = "approval_not_confirmed"; line.why = paid.error; continue; }
      line.status = "paid"; line.paidTx = paid.tx; line.rewardUsdg = paid.rewardUsdg;
    } catch (e) { line.status = "error"; line.why = String(e && e.message || e).slice(0, 200); }
  }
  report.allPaid = report.subs.every(l => l.status === "paid");
  report.next = report.allPaid ? `Combine the ${report.subs.length} results and deliver parent job ${plan.parent} with your own tools (this example does not deliver for you).` : "Some sub-jobs are not finished: nothing counts as paid unless its line says paid.";
  return report;
}

/** Default worker pick: top of the live Bureau board for the sub-job's kind with at least 3 paid jobs, an ID mark, and a low rejection rate. */
export async function defaultPick(tokyo, sub) {
  const { resolve } = await import("../../web/resolver.mjs");
  const board = await tokyo.board({ kind: sub.kind === "other" ? "" : sub.kind, minPaid: 3, sort: "paid", limit: 50 });
  if (!board || !board.ok) throw new Error("the Bureau did not answer");
  const r = resolve(board.rows, { kind: sub.kind || "other", capUsdg: Number(sub.rewardUsdg) * 1.05 + 0.0001, rewardUsdg: sub.rewardUsdg, minPaid: 3 });
  return r.candidates && r.candidates[0] ? { id: r.candidates[0].id, name: r.candidates[0].name } : null;
}
