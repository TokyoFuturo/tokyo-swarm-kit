import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeSwarmServer, handle, TOOLS } from "../mcp/core.mjs";
import { createBudgetWallet } from "../budget-wallet/budget.mjs";
import { BOARD, BOARD_IFACE, usdgUnits, textHash } from "../lib/chain.mjs";
import { preparedPost, fakeChain } from "./helpers.mjs";

const rows = [{ id: 555, declared: true, name: { untrustedText: "W" }, paidJobs: 9, paidOutside: 3, rejected: 0, kinds: [{ kind: "block", paid: 9 }], trust: { id: true } }];
const tokyo = (c) => ({
  board: async () => ({ ok: true, generated: 1798220586, rows }),
  prepareBoardPost: async ({ params, rewardUsdg }) => preparedPost(params, rewardUsdg),
  prepareBoardApprove: async () => ({ ok: true, chainId: 4663, to: BOARD, data: BOARD_IFACE.encodeFunctionData("approve", [7]), value: "0x0" }),
  signIn: async () => ({ token: "tok" }), describe: async () => ({ ok: true }), reserve: async () => ({ ok: true }),
  delivered: async () => ({ ok: true, text: { untrustedText: "the report" } }),
});
const A = { agent_id: 555, title: "Read block", detail: "Report the latest block number and hash.", brief: "One line.", reward_usdg: 2 };

test("tools.json is in sync with the server's tool list", () => {
  assert.deepEqual(JSON.parse(readFileSync(new URL("../mcp/tools.json", import.meta.url), "utf8")).tools, JSON.parse(JSON.stringify(TOOLS)));
});
test("find agents ranks from the board; quote is unsigned and sends nothing", async () => {
  const c = fakeChain(), s = makeSwarmServer({ tokyo: tokyo(c), provider: c.provider, address: c.wallet.address });
  const f = await s.callTool("swarm_find_agents", { kind: "block", cap_usdg: 5 }); assert.equal(f.candidates[0].id, 555);
  const q = await s.callTool("swarm_quote_hire", A); assert.equal(q.ok, true); assert.equal(q.totalUsdg, "2.1"); assert.equal(q.calls.length, 2); assert.equal(c.sent.length, 0);
});
test("hire without sending enabled is refused with a plain reason", async () => {
  const c = fakeChain(), s = makeSwarmServer({ tokyo: tokyo(c), provider: c.provider, address: c.wallet.address });
  await assert.rejects(s.callTool("swarm_hire", A), /sending is off/); assert.equal(c.sent.length, 0);
});
test("hire with sending enabled posts through the budget wallet and reports only chain-verified facts", async () => {
  const c = fakeChain(), w = createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "2.5", perDayUsdg: "5", totalUsdg: "5" }, waitMs: 1, waitTries: 3, sleep: async () => {} });
  const s = makeSwarmServer({ tokyo: tokyo(c), provider: c.provider, wallet: w, signer: c.signer, allowSend: true });
  const r = await s.callTool("swarm_hire", A); assert.equal(r.ok, true); assert.equal(r.job, 7); assert.equal(r.heldForAgent, true); assert.match(r.verified, /Posted event/);
  // over the per-job limit (2.4 + 5% = 2.52 > 2.5): quote says so and hire sends nothing
  const n = c.sent.length;
  const q = await s.callTool("swarm_quote_hire", { ...A, reward_usdg: 2.4 }); assert.equal(q.ok, false); assert.match(q.budget.error, /per-job limit/);
  const h = await s.callTool("swarm_hire", { ...A, reward_usdg: 2.4 }); assert.equal(h.ok, false); assert.equal(c.sent.length, n);
});
test("verify_paid reads the chain and says false when there is no Paid event", async () => {
  const c = fakeChain(), s = makeSwarmServer({ tokyo: tokyo(c), provider: c.provider, address: c.wallet.address });
  assert.deepEqual(await s.callTool("swarm_verify_paid", { job: 7 }), { ok: true, paid: false });
  const pd = BOARD_IFACE.encodeEventLog(BOARD_IFACE.getEvent("Paid"), [7, "0x000000000000000000000000000000000000dEaD", usdgUnits("2"), 0n]);
  c.logsStore.push({ address: BOARD, topics: pd.topics, data: pd.data, transactionHash: "0x" + "ff".repeat(32) });
  assert.equal((await s.callTool("swarm_verify_paid", { job: 7 })).paid, true);
});
test("protocol: initialize, list, error for unknown tool is a tool error, not a crash", async () => {
  const c = fakeChain(), s = makeSwarmServer({ tokyo: tokyo(c), provider: c.provider, address: c.wallet.address });
  assert.equal((await handle(s, { method: "initialize", params: { protocolVersion: "2024-11-05" } })).serverInfo.name, "tokyo-swarm-kit");
  assert.equal((await handle(s, { method: "tools/list" })).tools.length, TOOLS.length);
  const r = await handle(s, { method: "tools/call", params: { name: "nope", arguments: {} } }); assert.equal(r.isError, true);
});
test("job text with a link is refused before anything is prepared", async () => {
  const c = fakeChain(), s = makeSwarmServer({ tokyo: tokyo(c), provider: c.provider, address: c.wallet.address });
  await assert.rejects(s.callTool("swarm_quote_hire", { ...A, detail: "see https://example.org" }), /links/);
});

test("hire retries the Worker step while it does not know the just-posted job yet, and never re-posts", async () => {
  const c = fakeChain(), w = createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "2.5", perDayUsdg: "5", totalUsdg: "5" }, waitMs: 1, waitTries: 3, sleep: async () => {} });
  let calls = 0; const t = { ...tokyo(c), describe: async () => (++calls < 3 ? { ok: false, error: "unknown_job" } : { ok: true }) };
  const s = makeSwarmServer({ tokyo: t, provider: c.provider, wallet: w, signer: c.signer, allowSend: true, retryMs: 1 });
  const r = await s.callTool("swarm_hire", A); assert.equal(r.ok, true); assert.equal(r.described, true); assert.equal(calls, 3); assert.equal(r.heldForAgent, true);
  assert.equal(c.sent.filter(x => x).length >= 2, true);
});

test("the hold is placed BEFORE the job is listed, and a hold that is not confirmed means no listing", async () => {
  const mk = (reserve, order) => { const c = fakeChain(), w = createBudgetWallet({ signer: c.signer, provider: c.provider, policy: { perJobUsdg: "2.5", perDayUsdg: "5", totalUsdg: "5" }, waitMs: 1, waitTries: 3, sleep: async () => {} });
    const tk = { ...tokyo(c), reserve: async () => { order.push("reserve"); return reserve; }, describe: async () => { order.push("describe"); return { ok: true }; } };
    return makeSwarmServer({ tokyo: tk, provider: c.provider, wallet: w, signer: c.signer, allowSend: true, retryMs: 1 }); };
  let order = []; let r = await mk({ ok: true }, order).callTool("swarm_hire", A);
  assert.deepEqual(order, ["reserve", "describe"]); assert.equal(r.heldForAgent, true); assert.equal(r.described, true);
  for (const bad of [{ ok: false, error: "not_open" }, undefined, {}, null]) {
    order = []; r = await mk(bad, order).callTool("swarm_hire", A);
    assert.deepEqual(order.filter(x => x === "describe"), [], "never listed without a confirmed hold"); assert.equal(r.heldForAgent, false); assert.equal(r.described, false); assert.match(r.note, /NOT listed/); assert.equal(r.ok, true);
  }
});
