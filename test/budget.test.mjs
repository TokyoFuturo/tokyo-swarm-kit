import { test } from "node:test";
import assert from "node:assert/strict";
import { createBudgetWallet, makeLedger, parsePolicy } from "../budget-wallet/budget.mjs";
import { jobText, usdgUnits, BOARD, BOARD_IFACE, textHash, canon } from "../lib/chain.mjs";
import { preparedPost, fakeChain, P, postedLog } from "./helpers.mjs";

const params = jobText(P);
const mk = (over = {}, chainOpts = {}) => { const c = fakeChain(chainOpts); const w = createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "5", perDayUsdg: "10", totalUsdg: "12", maxOpenJobs: 3, ...over }, waitMs: 1, waitTries: 3, sleep: async () => {} }); return { c, w }; };

test("policy must be ordered and above zero", () => {
  assert.throws(() => parsePolicy({ perJobUsdg: "10", perDayUsdg: "5", totalUsdg: "50" }), /perJob <= perDay/);
  assert.throws(() => parsePolicy({ perJobUsdg: "0", perDayUsdg: "5", totalUsdg: "50" }), /above zero/);
});
test("a post inside the limits is sent as approve then post, and counts only after the receipt matches", async () => {
  const { c, w } = mk();
  const r = await w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" });
  assert.equal(r.ok, true); assert.equal(r.job, 7);
  assert.equal(c.sent.length, 2); assert.equal(c.sent[0].to.toLowerCase(), "0x5fc5360d0400a0fd4f2af552add042d716f1d168"); assert.equal(c.sent[1].to.toLowerCase(), BOARD.toLowerCase());
  assert.equal(w.status().spentTotalUsdg, "2.1");
});
test("over the per-job limit is refused before anything is sent", async () => {
  const { c, w } = mk();
  await assert.rejects(w.postJob({ prepared: preparedPost(params, "5"), params, rewardUsdg: "5" }), /per-job limit/);   // 5 + 5% fee = 5.25 > 5
  assert.equal(c.sent.length, 0);
});
test("the 24-hour and total limits stop later jobs", async () => {
  const { c, w } = mk();
  for (const r of ["4", "4"]) await w.postJob({ prepared: preparedPost(params, r), params, rewardUsdg: r });   // 4.2 + 4.2 = 8.4
  await assert.rejects(w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" }), /24-hour limit/);   // +2.1 = 10.5 > 10
  assert.equal(c.sent.length, 4);
});
test("the 24-hour window rolls: an old spend stops counting", async () => {
  let t = 1_000_000_000_000; const c = fakeChain();
  const w = createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "5", perDayUsdg: "5", totalUsdg: "50" }, now: () => t, waitMs: 1, waitTries: 3, sleep: async () => {} });
  await w.postJob({ prepared: preparedPost(params, "4"), params, rewardUsdg: "4" });
  await assert.rejects(w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" }), /24-hour/);
  t += 25 * 3600_000;
  const r = await w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" }); assert.equal(r.ok, true);
});
test("max open jobs", async () => {
  const { w } = mk({ perJobUsdg: "2.5", perDayUsdg: "50", totalUsdg: "50", maxOpenJobs: 1 });
  await w.postJob({ prepared: preparedPost(params, "1"), params, rewardUsdg: "1" });
  await assert.rejects(w.postJob({ prepared: preparedPost(params, "1"), params, rewardUsdg: "1" }), /already open/);
});
test("a tampered prepared call is refused and nothing is sent or counted", async () => {
  const cases = [{ hash: "0x" + "11".repeat(32) }, { reward: usdgUnits("3") }, { token: "0x6354a37799e96ed6CCaeCfFbE1c100FA7F30cec8" }, { kind: 1 }, { chainId: 1 }, { value: "0x1" }, { to: "0x000000000000000000000000000000000000dEaD" }, { spender: "0x000000000000000000000000000000000000dEaD" }, { approveAmount: usdgUnits("50") }];
  for (const tamper of cases) {
    const { c, w } = mk();
    await assert.rejects(w.postJob({ prepared: preparedPost(params, "2", { tamper }), params, rewardUsdg: "2" }), /REFUSED/, JSON.stringify(tamper, (k, v) => typeof v === "bigint" ? String(v) : v));
    assert.equal(c.sent.length, 0); assert.equal(w.status().spentTotalUsdg, "0");
  }
});
test("a receipt without a matching Posted event is NOT treated as posted, and the amount stays counted", async () => {
  const { c, w } = mk({}, { postedOverride: postedLog({ id: 9, poster: "0x000000000000000000000000000000000000dEaD", reward: usdgUnits("2"), params }) });
  const r = await w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" });
  assert.equal(r.ok, false); assert.equal(r.error, "no_matching_post");
  assert.equal(w.status().spentTotalUsdg, "2.1");   // unknown stays counted
});
test("a reverted post releases the reservation", async () => {
  const { w } = mk({}, { status: 0 });
  const r = await w.postJob({ prepared: preparedPost(params, "2", { needApprove: false }), params, rewardUsdg: "2" });
  assert.equal(r.ok, false); assert.equal(r.error, "reverted"); assert.equal(w.status().spentTotalUsdg, "0");
});
test("no receipt yet: reported as unconfirmed, amount stays counted, no second post", async () => {
  const { w } = mk({}, { hold: true });
  const r = await w.postJob({ prepared: preparedPost(params, "2", { needApprove: false }), params, rewardUsdg: "2" });
  assert.equal(r.error, "post_unconfirmed"); assert.equal(w.status().spentTotalUsdg, "2.1");
});
test("an error thrown after the node took the tx keeps the amount counted", async () => {
  const { w } = mk({}, { throwOnPost: true });
  await assert.rejects(w.postJob({ prepared: preparedPost(params, "2", { needApprove: false }), params, rewardUsdg: "2" }), /timeout/);
  assert.equal(w.status().spentTotalUsdg, "2.1");
});
test("dry run checks everything and sends nothing", async () => {
  const { c, w } = mk();
  const r = await w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2", dryRun: true });
  assert.equal(r.dryRun, true); assert.equal(r.wouldSpendUsdg, "2.1"); assert.equal(c.sent.length, 0); assert.equal(w.status().spentTotalUsdg, "0");
});
test("approveDelivery refuses a job we did not post, a job with no delivery, and text that does not match the delivered hash", async () => {
  const { c, w } = mk();
  const ap = { ok: true, chainId: 4663, to: BOARD, data: BOARD_IFACE.encodeFunctionData("approve", [7]), value: "0x0" };
  await assert.rejects(w.approveDelivery({ prepared: ap, job: 7, deliveredText: "x" }), /did not post/);
  await w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" });
  await assert.rejects(w.approveDelivery({ prepared: ap, job: 7, deliveredText: "x" }), /nothing is delivered/);
  const dl = BOARD_IFACE.encodeEventLog(BOARD_IFACE.getEvent("Delivered"), [7, "0x000000000000000000000000000000000000dEaD", textHash("the real report")]);
  c.logsStore.push({ address: BOARD, topics: dl.topics, data: dl.data, transactionHash: "0x" + "ee".repeat(32) });
  await assert.rejects(w.approveDelivery({ prepared: ap, job: 7, deliveredText: "a different report" }), /does not match the hash/);
  const before = c.sent.length;
  // right text, but no Paid event on chain: the approval is mined and still NOT treated as paid
  const r = await w.approveDelivery({ prepared: ap, job: 7, deliveredText: "the real report" });
  assert.equal(c.sent.length, before + 1); assert.equal(r.ok, false); assert.equal(r.error, "no_paid_event");
  // now the chain shows Paid
  const pd = BOARD_IFACE.encodeEventLog(BOARD_IFACE.getEvent("Paid"), [7, "0x000000000000000000000000000000000000dEaD", usdgUnits("2"), 0n]);
  c.logsStore.push({ address: BOARD, topics: pd.topics, data: pd.data, transactionHash: "0x" + "ff".repeat(32) });
  const r2 = await w.approveDelivery({ prepared: ap, job: 7, deliveredText: "the real report" });
  assert.equal(r2.ok, true); assert.equal(r2.rewardUsdg, "2");
});
test("a wrong approve(job) in the prepared call is refused", async () => {
  const { c, w } = mk(); await w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" });
  const dl = BOARD_IFACE.encodeEventLog(BOARD_IFACE.getEvent("Delivered"), [7, "0x000000000000000000000000000000000000dEaD", textHash("r")]);
  c.logsStore.push({ address: BOARD, topics: dl.topics, data: dl.data, transactionHash: "0x" + "ee".repeat(32) });
  await assert.rejects(w.approveDelivery({ prepared: { ok: true, chainId: 4663, to: BOARD, data: BOARD_IFACE.encodeFunctionData("approve", [8]), value: "0x0" }, job: 7, deliveredText: "r" }), /not approve\(7\)/);
});
test("the ledger file round-trips and holds no key", async () => {
  const { mkdtempSync, readFileSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const f = join(mkdtempSync(join(tmpdir(), "bw-")), "l.ledger.json"); const c = fakeChain();
  const w = createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "5", perDayUsdg: "10", totalUsdg: "12" }, ledger: makeLedger(f), waitMs: 1, waitTries: 3, sleep: async () => {} });
  await w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" });
  const w2 = createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "5", perDayUsdg: "10", totalUsdg: "12" }, ledger: makeLedger(f) });
  assert.equal(w2.status().spentTotalUsdg, "2.1");
  assert.ok(!readFileSync(f, "utf8").includes(c.wallet.privateKey.slice(2)));
});

test("rejectDelivery: only for a job we posted with a delivery on chain, a reason, and exactly reject(job, hash(reason)); then it is recorded", async () => {
  const { c, w } = mk();
  const mkRej = (job, reason, over = {}) => ({ ok: true, chainId: 4663, to: BOARD, data: BOARD_IFACE.encodeFunctionData("reject", [job, textHash(reason)]), value: "0x0", ...over });
  await assert.rejects(w.rejectDelivery({ prepared: mkRej(7, "r"), job: 7, reason: "r" }), /did not post/);
  await w.postJob({ prepared: preparedPost(params, "2"), params, rewardUsdg: "2" });
  await assert.rejects(w.rejectDelivery({ prepared: mkRej(7, "r"), job: 7, reason: "r" }), /nothing is delivered/);
  const dl = BOARD_IFACE.encodeEventLog(BOARD_IFACE.getEvent("Delivered"), [7, "0x000000000000000000000000000000000000dEaD", textHash("x")]);
  c.logsStore.push({ address: BOARD, topics: dl.topics, data: dl.data, transactionHash: "0x" + "ee".repeat(32) });
  const before = c.sent.length;
  await assert.rejects(w.rejectDelivery({ prepared: mkRej(7, "r"), job: 7, reason: "" }), /reason/);
  await assert.rejects(w.rejectDelivery({ prepared: mkRej(7, "r"), job: 7, reason: "x".repeat(501) }), /reason/);
  await assert.rejects(w.rejectDelivery({ prepared: mkRej(8, "r"), job: 7, reason: "r" }), /not reject\(7/);
  await assert.rejects(w.rejectDelivery({ prepared: mkRej(7, "another reason"), job: 7, reason: "r" }), /reason hash/);
  await assert.rejects(w.rejectDelivery({ prepared: { ...mkRej(7, "r"), data: BOARD_IFACE.encodeFunctionData("approve", [7]) }, job: 7, reason: "r" }), /not reject\(7/);
  await assert.rejects(w.rejectDelivery({ prepared: mkRej(7, "r", { to: "0x000000000000000000000000000000000000dEaD" }), job: 7, reason: "r" }), /not to the Tokyo job board/);
  await assert.rejects(w.rejectDelivery({ prepared: mkRej(7, "r", { value: "0x1" }), job: 7, reason: "r" }), /ETH/);
  assert.equal(c.sent.length, before, "nothing was signed by any refused call");
  const r = await w.rejectDelivery({ prepared: mkRej(7, "No readable text was delivered."), job: 7, reason: "No readable text was delivered." });
  assert.equal(r.ok, true); assert.equal(r.rejected, true); assert.equal(c.sent.length, before + 1);
  assert.equal(w.ledger.entries().find(e => e.job === 7).rejected, true);
});
