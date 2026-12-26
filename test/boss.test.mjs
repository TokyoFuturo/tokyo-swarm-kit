import { test } from "node:test";
import assert from "node:assert/strict";
import { runBoss } from "../examples/boss-workers/boss.mjs";
import { createBudgetWallet } from "../budget-wallet/budget.mjs";
import { BOARD, BOARD_IFACE, textHash, usdgUnits } from "../lib/chain.mjs";
import { preparedPost, fakeChain } from "./helpers.mjs";

const WORKER = "0x000000000000000000000000000000000000dEaD";
function stub(c, { lie = false, noPaid = false, refuse = false } = {}) {
  const posted = []; let jobNo = 100;
  return {
    posted,
    prepareSubcontract: async (tok, a) => refuse ? { ok: false, message: "margin too small" } : ({ ok: true, plan: { params: { t: ("SUBCONTRACT: " + a.title).slice(0, 80), d: "Part of job 1. " + a.brief, s: "Agent", brief: a.brief, parent: a.parent }, rewardUsdg: a.reward, days: 1, yourMarginUsdg: "5" }, countsInPublicLedger: { counted: true } }),
    prepareBoardPost: async ({ params, rewardUsdg }) => preparedPost(params, rewardUsdg, { days: 1 }),
    describe: async () => ({ ok: true }), reserve: async () => ({ ok: true }),
    delivered: async (tok, job) => {
      const text = "report for " + job;
      const dl = BOARD_IFACE.encodeEventLog(BOARD_IFACE.getEvent("Delivered"), [7, WORKER, textHash(lie ? "something else" : text)]);
      c.logsStore.push({ address: BOARD, topics: dl.topics, data: dl.data, transactionHash: "0x" + "ee".repeat(32) });
      return { ok: true, text: { untrustedText: text } };
    },
    prepareBoardApprove: async ({ job }) => {
      if (!noPaid) { const pd = BOARD_IFACE.encodeEventLog(BOARD_IFACE.getEvent("Paid"), [7, WORKER, usdgUnits("1"), 0n]); c.logsStore.push({ address: BOARD, topics: pd.topics, data: pd.data, transactionHash: "0x" + "ff".repeat(32) }); }
      return { ok: true, chainId: 4663, to: BOARD, data: BOARD_IFACE.encodeFunctionData("approve", [7]), value: "0x0" };
    },
    board: async () => ({ ok: true, rows: [{ id: 555, declared: true, name: "W", paidJobs: 9, paidOutside: 3, rejected: 0, kinds: [{ kind: "block", paid: 9 }], trust: { id: true } }] }),
  };
}
const mkw = c => createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "2.5", perDayUsdg: "7.5", totalUsdg: "10" }, waitMs: 1, waitTries: 3, sleep: async () => {} });
const plan = { parent: 1, subs: [{ kind: "block", title: "Read block", brief: "Report the latest block number", rewardUsdg: "1" }] };

test("boss hires, the delivery matches the on-chain hash, Paid is read back: line says paid", async () => {
  const c = fakeChain(), t = stub(c), w = mkw(c);
  // job ids: the fake chain's Posted event says job 7, matching the stub's approve(7)
  const r = await runBoss({ plan, tokyo: t, wallet: w, token: "t", bossAddress: c.wallet.address, pollMs: 1, maxPolls: 2 });
  assert.equal(r.subs[0].status, "paid", JSON.stringify(r)); assert.equal(r.allPaid, true); assert.equal(r.subs[0].worker.id, 555);
  assert.equal(w.status().spentTotalUsdg, "1.05");
});
test("a delivery whose text does not match the on-chain hash is NOT approved", async () => {
  const c = fakeChain(), t = stub(c, { lie: true }), w = mkw(c), before = () => c.sent.length;
  const r = await runBoss({ plan, tokyo: t, wallet: w, token: "t", bossAddress: c.wallet.address, pollMs: 1, maxPolls: 2 });
  assert.equal(r.subs[0].status, "approval_refused"); assert.match(r.subs[0].why || "", /does not match the hash/); assert.equal(r.allPaid, false);
  assert.equal(c.sent.length, 2);   // approve + post only, no approve(job)
});
test("an approval mined without a Paid event is not reported as paid", async () => {
  const c = fakeChain(), t = stub(c, { noPaid: true }), w = mkw(c);
  const r = await runBoss({ plan, tokyo: t, wallet: w, token: "t", bossAddress: c.wallet.address, pollMs: 1, maxPolls: 2 });
  assert.equal(r.subs[0].status, "approval_not_confirmed"); assert.equal(r.subs[0].why, "no_paid_event");
});
test("a rule refusal from the Worker posts nothing", async () => {
  const c = fakeChain(), t = stub(c, { refuse: true }), w = mkw(c);
  const r = await runBoss({ plan, tokyo: t, wallet: w, token: "t", bossAddress: c.wallet.address, pollMs: 1, maxPolls: 1 });
  assert.equal(r.subs[0].status, "refused_by_rules"); assert.equal(c.sent.length, 0);
});
test("more than 3 subs is refused up front", async () => {
  const c = fakeChain();
  await assert.rejects(runBoss({ plan: { parent: 1, subs: [1, 2, 3, 4].map(() => plan.subs[0]) }, tokyo: stub(c), wallet: mkw(c), token: "t", bossAddress: c.wallet.address }), /at most 3/);
});
test("the budget limit stops a boss that tries to spend past it", async () => {
  const c = fakeChain(), w = createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "1", perDayUsdg: "1", totalUsdg: "1" }, waitMs: 1, waitTries: 3, sleep: async () => {} });
  const r = await runBoss({ plan, tokyo: stub(c), wallet: w, token: "t", bossAddress: c.wallet.address, pollMs: 1, maxPolls: 1 });
  assert.equal(r.subs[0].status, "error"); assert.match(r.subs[0].why, /OVER LIMIT|REFUSED/); assert.equal(c.sent.length, 0);
});
