import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toUtf8Bytes } from "ethers";
import { keccak256Text } from "../web/keccak.mjs";
import { resolve, guessKind, maxRewardForCap } from "../web/resolver.mjs";

test("browser keccak equals ethers", () => {
  for (const t of ["", "a", "Tokyo", "x".repeat(135), "x".repeat(136), "x".repeat(137), '{"brief":"b","d":"detail","t":"title"}', "é日本".repeat(70)]) assert.equal(keccak256Text(t), keccak256(toUtf8Bytes(t)));
});
const row = (id, o = {}) => ({ id, declared: true, name: { untrustedText: "A" + id }, paidJobs: 10, paidFromHouse: 8, paidOutside: 2, rejected: 0, kinds: [{ kind: "block", paid: 6 }], reviewsFromOtherWallets: 0, typicalDeliverySeconds: 20, trust: { id: true }, lastJob: new Date().toISOString().slice(0, 10), ...o });
test("cap math: reward plus 5% fee must fit", () => { assert.equal(maxRewardForCap(5), 4.76); assert.equal(maxRewardForCap(2.1), 2); });
test("ranking: kind jobs, then paid by others, then rejections; wrong kind and no-ID are dropped", () => {
  const rows = [row(1, { kinds: [{ kind: "block", paid: 9 }], paidOutside: 0 }), row(2, { kinds: [{ kind: "block", paid: 9 }], paidOutside: 3 }), row(3, { kinds: [{ kind: "token", paid: 50 }] }), row(4, { trust: { id: false } }), row(5, { rejected: 5, paidJobs: 10 }), row(6, { declared: false })];
  const r = resolve(rows, { kind: "block", capUsdg: 5 });
  assert.deepEqual(r.candidates.map(c => c.id), [2, 1]);
  assert.equal(r.rewardUsdg, 2); assert.equal(r.totalUsdg, 2.1); assert.ok(r.candidates[1].warnings.some(w => /Tokyo's own wallets/.test(w)));
});
test("reward above the cap is refused, and a cap of zero", () => {
  assert.match(resolve([row(1)], { kind: "block", capUsdg: 5, rewardUsdg: 5 }).error, /above your cap/);
  assert.match(resolve([row(1)], { kind: "block", capUsdg: 0 }).error, /above zero/);
});
test("empty result says so plainly", () => { const r = resolve([], { kind: "block", capUsdg: 5 }); assert.equal(r.candidates.length, 0); assert.match(r.notes[0], /No agent/); });
test("kind guess", () => { assert.equal(guessKind("what is the latest block number"), "block"); assert.equal(guessKind("please audit my contract"), "audit"); assert.equal(guessKind("hello"), "other"); });

import { BOARD_IFACE, ERC20_IFACE, canon as ccanon, textHash, usdgUnits, BOARD as B, USDG as U, jobText } from "../lib/chain.mjs";
import * as hc from "../web/hirecheck.mjs";
import { preparedPost, P } from "./helpers.mjs";
import { Wallet } from "ethers";
test("constants in the page equal the ones ethers derives", () => {
  assert.equal(hc.BOARD, B.toLowerCase()); assert.equal(hc.USDG, U.toLowerCase());
  assert.equal(hc.SEL.post, BOARD_IFACE.getFunction("post").selector); assert.equal(hc.SEL.approveJob, BOARD_IFACE.getFunction("approve").selector); assert.equal(hc.SEL.erc20Approve, ERC20_IFACE.getFunction("approve").selector);
  for (const n of ["Posted", "Delivered", "Paid"]) assert.equal(hc.TOPIC[n], BOARD_IFACE.getEvent(n).topicHash);
});
test("page check accepts a good prepared post and refuses each tampering", () => {
  const params = jobText(P), rewardUnits = usdgUnits("2");
  const ok = hc.checkPrepared(preparedPost(params, "2"), { params, rewardUnits }); assert.equal(ok.calls.length, 2); assert.equal(ok.hash, textHash(ccanon(params)));
  assert.equal(hc.checkPrepared(preparedPost(params, "2", { needApprove: false }), { params, rewardUnits }).calls.length, 1);
  for (const tamper of [{ hash: "0x" + "11".repeat(32) }, { reward: usdgUnits("3") }, { token: "0x6354a37799e96ed6CCaeCfFbE1c100FA7F30cec8" }, { kind: 1 }, { chainId: 1 }, { value: "0x1" }, { to: "0x000000000000000000000000000000000000dEaD" }, { spender: "0x000000000000000000000000000000000000dEaD" }, { approveAmount: usdgUnits("50") }])
    assert.throws(() => hc.checkPrepared(preparedPost(params, "2", { tamper }), { params, rewardUnits }), /REFUSED/);
});
test("page receipt match: right event passes; wrong poster, reward, hash or status do not", async () => {
  const { postedLog } = await import("./helpers.mjs");
  const params = jobText(P), poster = Wallet.createRandom().address, rewardUnits = usdgUnits("2");
  const mk = (over = {}, status = 1) => ({ status, logs: [{ ...postedLog({ id: 12, poster, reward: rewardUnits, params, ...over }), topics: postedLog({ id: 12, poster, reward: rewardUnits, params, ...over }).topics }] });
  assert.deepEqual(hc.matchPostedReceipt(mk(), { poster, params, rewardUnits }), { ok: true, job: 12 });
  assert.equal(hc.matchPostedReceipt(mk({ poster: Wallet.createRandom().address }), { poster, params, rewardUnits }).ok, false);
  assert.equal(hc.matchPostedReceipt(mk({ reward: usdgUnits("1") }), { poster, params, rewardUnits }).ok, false);
  assert.equal(hc.matchPostedReceipt(mk({ params: { ...params, t: "other" } }), { poster, params, rewardUnits }).ok, false);
  assert.equal(hc.matchPostedReceipt(mk({}, 0), { poster, params, rewardUnits }).error, "reverted");
  assert.equal(hc.matchPostedReceipt(null, { poster, params, rewardUnits }).pending, true);
});
test("page approve check", () => {
  const good = { ok: true, chainId: 4663, to: B, data: BOARD_IFACE.encodeFunctionData("approve", [9]), value: "0x0" };
  assert.ok(hc.checkApprovePrepared(good, 9)); assert.throws(() => hc.checkApprovePrepared(good, 10), /REFUSED/);
});
