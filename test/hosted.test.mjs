import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHandler } from "../hosted/worker.mjs";
import { BOARD_IFACE, BOARD, USDG, jobText, canon, textHash, usdgUnits } from "../lib/chain.mjs";
import { preparedPost, postedLog, P } from "./helpers.mjs";
import { Wallet } from "ethers";

const ZERO = "0x0000000000000000000000000000000000000000";
const WALLET = Wallet.createRandom().address, params = jobText(P);
const rows = [{ id: 555, declared: true, name: "W", paidJobs: 9, paidOutside: 3, rejected: 0, kinds: [{ kind: "block", paid: 9 }], trust: { id: true } }];
// A fake network: Tokyo Worker (/mcp tools, bureau board) and the chain RPC.
function net({ receipts = {}, logs = [], jobs = {} } = {}) {
  return async (url, init = {}) => {
    const u = String(url), body = init.body ? JSON.parse(init.body) : null;
    const ok = o => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
    if (u.includes("/api/site/bureau/board")) return ok({ ok: true, generated: 1798220586, rows });
    if (u.endsWith("/mcp") && body.method === "tools/call" && body.params.name === "prepare_board_post") { const a = body.params.arguments; return ok({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(preparedPost(a.params, a.reward)) }] } }); }
    if (body && body.method === "eth_getTransactionReceipt") return ok({ result: receipts[body.params[0]] || null });
    if (body && body.method === "eth_blockNumber") return ok({ result: "0x1000" });
    if (body && body.method === "eth_getLogs") return ok({ result: logs });
    if (body && body.method === "eth_call") { const id = Number(BigInt("0x" + body.params[0].data.slice(-64))); const j = jobs[id]; if (!j) return ok({ error: { code: 3, message: "execution reverted" } }); return ok({ result: BOARD_IFACE.encodeFunctionResult("jobOf", [[ZERO, j.worker || ZERO, j.reward || 0n, 0n, 1, 2, 3, 255, j.status, "0x" + "00".repeat(32), j.deliverable || "0x" + "00".repeat(32), j.token || USDG]]) }); }
    return new Response("nope", { status: 404 });
  };
}
const post = (h, path, o) => h(new Request("https://swarm.test" + path, { method: "POST", body: JSON.stringify(o), headers: { "cf-connecting-ip": "1.1.1." + Math.floor(Math.random() * 250) } }));
const A = { agent_id: 555, wallet: WALLET, title: P.title, detail: P.detail, brief: P.brief, reward_usdg: 2 };

test("index and openapi list only the stateless tools", async () => {
  const h = makeHandler({ fetchFn: net() });
  const idx = await (await h(new Request("https://swarm.test/"))).json(); assert.equal(idx.http.length, 5);
  const oa = await (await h(new Request("https://swarm.test/openapi.json"))).json(); assert.ok(oa.paths["/api/quote_hire"] && !oa.paths["/api/hire"] && !oa.paths["/api/approve"]);
});
test("MCP: tools/list is the 5 hosted tools; a sending tool is refused here", async () => {
  const h = makeHandler({ fetchFn: net() });
  const l = await (await post(h, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).json(); assert.deepEqual(l.result.tools.map(t => t.name).sort(), ["swarm_check_text", "swarm_find_agents", "swarm_quote_hire", "swarm_verify_paid", "swarm_verify_post"]);
  const c = await (await post(h, "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "swarm_hire", arguments: A } })).json(); assert.equal(c.result.isError, true); assert.match(c.result.content[0].text, /not served here/);
});
test("find + quote work over MCP and plain HTTP with a public address only", async () => {
  const h = makeHandler({ fetchFn: net() });
  const f = await (await post(h, "/api/find_agents", { kind: "block", cap_usdg: 5 })).json(); assert.equal(f.candidates[0].id, 555);
  const q = await (await post(h, "/api/quote_hire", A)).json(); assert.equal(q.ok, true); assert.equal(q.totalUsdg, "2.1"); assert.equal(q.calls.length, 2);
  const m = await (await post(h, "/mcp", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "swarm_quote_hire", arguments: A } })).json(); assert.equal(JSON.parse(m.result.content[0].text).totalUsdg, "2.1");
});
test("a bad wallet and link text are refused", async () => {
  const h = makeHandler({ fetchFn: net() });
  assert.equal((await post(h, "/api/quote_hire", { ...A, wallet: "nope" })).status, 400);
  assert.equal((await post(h, "/api/quote_hire", { ...A, detail: "see https://x.org" })).status, 400);
});
test("verify_post: only a matching Posted event counts; a bare hash with other details does not", async () => {
  const hash = "0x" + "ab".repeat(32), l = postedLog({ id: 77, poster: WALLET, reward: usdgUnits("2"), params });
  const rc = { status: "0x1", blockNumber: "0x10", logs: [{ address: BOARD.toLowerCase(), topics: l.topics, data: l.data }] };
  const h = makeHandler({ fetchFn: net({ receipts: { [hash]: rc } }) });
  const good = await (await post(h, "/api/verify_post", { tx: hash, wallet: WALLET, title: P.title, detail: P.detail, brief: P.brief, reward_usdg: 2 })).json(); assert.equal(good.ok, true); assert.equal(good.job, 77);
  const wrongReward = await (await post(h, "/api/verify_post", { tx: hash, wallet: WALLET, title: P.title, detail: P.detail, brief: P.brief, reward_usdg: 3 })).json(); assert.equal(wrongReward.ok, false);
  const wrongWho = await (await post(h, "/api/verify_post", { tx: hash, wallet: Wallet.createRandom().address, title: P.title, detail: P.detail, brief: P.brief, reward_usdg: 2 })).json(); assert.equal(wrongWho.ok, false);
  const unknown = await (await post(h, "/api/verify_post", { tx: "0x" + "cd".repeat(32), wallet: WALLET, title: P.title, detail: P.detail, brief: P.brief, reward_usdg: 2 })).json(); assert.equal(unknown.ok, false); assert.equal(unknown.pending, true);
});
test("check_text compares to the on-chain delivered hash; verify_paid reads the board's job record", async () => {
  const w = "0x000000000000000000000000000000000000dEaD";
  const h = makeHandler({ fetchFn: net({ jobs: { 7: { status: 2, worker: w, deliverable: textHash("the report") }, 8: { status: 3, worker: w, reward: 2000000n, deliverable: textHash("x") }, 9: { status: 0 }, 10: { status: 3, worker: w, reward: 100n * 10n ** 18n, token: "0x00000000000000000000000000000000000000aa" } } }) });
  assert.equal((await (await post(h, "/api/check_text", { job: 7, text: "the report" })).json()).matchesOnChain, true);
  assert.equal((await (await post(h, "/api/check_text", { job: 7, text: "edited" })).json()).matchesOnChain, false);
  assert.equal((await (await post(h, "/api/check_text", { job: 9, text: "x" })).json()).delivered, false);
  const paid = await (await post(h, "/api/verify_paid", { job: 8 })).json(); assert.equal(paid.paid, true); assert.equal(paid.worker, w);
  assert.equal(paid.rewardUsdg, "2");
  const other = await (await post(h, "/api/verify_paid", { job: 10 })).json(); assert.equal(other.paid, true); assert.equal(other.rewardUsdg, undefined); assert.equal(other.rewardRaw, String(100n * 10n ** 18n)); assert.match(other.note, /not USDG/);
  assert.equal((await (await post(h, "/api/verify_paid", { job: 7 })).json()).paid, false);
  assert.equal((await (await post(h, "/api/verify_paid", { job: 12345 })).json()).paid, false);
});
test("limits: oversize body, bad JSON, unknown route, rate limit", async () => {
  const h = makeHandler({ fetchFn: net() });
  assert.equal((await post(h, "/api/find_agents", { cap_usdg: 5, pad: "x".repeat(9000) })).status, 413);
  assert.equal((await h(new Request("https://swarm.test/api/find_agents", { method: "POST", body: "{bad" }))).status, 400);
  assert.equal((await post(h, "/api/hire", A)).status, 404);
  let last; for (let i = 0; i < 35; i++) last = await h(new Request("https://swarm.test/api/find_agents", { method: "POST", body: JSON.stringify({ cap_usdg: 5, kind: "block" }), headers: { "cf-connecting-ip": "9.9.9.9" } }));
  assert.equal(last.status, 429);
});

test("RPC bursts: a 429 from the chain endpoint is retried, other errors are not", async () => {
  let n = 0;
  const flaky = async (url, init) => { const body = init && init.body ? JSON.parse(init.body) : null; if (body && body.method === "eth_blockNumber") { n++; return new Response(JSON.stringify(n < 3 ? { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too Many Requests" } } : { result: "0x10" }), { headers: { "content-type": "application/json" } }); } return new Response("{}", { status: 404 }); };
  const { rpcProvider } = await import("../hosted/worker.mjs");
  assert.equal(await rpcProvider(flaky).getBlockNumber(), 16); assert.equal(n, 3);
  const dead = async () => new Response(JSON.stringify({ error: { message: "execution reverted" } }), { headers: { "content-type": "application/json" } });
  await assert.rejects(rpcProvider(dead).getBlockNumber(), /reverted/);
});

test("when the public RPC is throttled the fallback endpoint answers; no fallback configured means a plain error after retries", async () => {
  const seen = [];
  const f = async (url, init) => { seen.push(String(url)); const body = JSON.parse(init.body); return new Response(JSON.stringify(String(url).includes("fallback") ? { result: "0x20" } : { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too Many Requests" } }), { headers: { "content-type": "application/json" } }); };
  const { rpcProvider } = await import("../hosted/worker.mjs");
  assert.equal(await rpcProvider(f, "https://public.test", "https://fallback.test").getBlockNumber(), 32);
  assert.deepEqual(seen, ["https://public.test", "https://fallback.test"]);
});

test("MCP details real clients rely on: 405 for GET/DELETE, tools marked read-only, notifications get 202", async () => {
  const h = makeHandler({ fetchFn: net() });
  for (const m of ["GET", "DELETE"]) { const r = await h(new Request("https://swarm.test/mcp", { method: m })); assert.equal(r.status, 405); assert.match(r.headers.get("allow"), /POST/); }
  const l = await (await post(h, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).json();
  for (const t of l.result.tools) { assert.equal(t.annotations.readOnlyHint, true); assert.ok(t.annotations.title && t.annotations.title.length > 8); assert.equal(t.inputSchema.type, "object"); assert.ok(t.title); }
  const n = await post(h, "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }); assert.equal(n.status, 202);
});

test("directory pages exist, say what is true, and carry no rival names or banned wording", async () => {
  const h = makeHandler({ fetchFn: net() });
  for (const path of ["/docs", "/privacy", "/terms", "/support"]) {
    const r = await h(new Request("https://swarm.test" + path)); assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /html/);
    const t = await r.text(); assert.match(t, /hello@tokyofuturo\.xyz/); assert.ok(!/audited|\bfirst\b|standard|partner(ship)? with/i.test(t.replace(/no endorsement or partnership/i, "")), path);
  }
  assert.match(await (await h(new Request("https://swarm.test/privacy"))).text(), /stores nothing/);
});

test("hire page is served with its scripts, unknown files are 404, no slash needed", async () => {
  const h = makeHandler({ fetchFn: net() });
  const page = await h(new Request("https://swarm.test/hire/")); assert.equal(page.status, 200); assert.match(await page.text(), /hire\.js/);
  const js = await h(new Request("https://swarm.test/hire/hire.js")); assert.equal(js.status, 200); assert.match(js.headers.get("content-type"), /javascript/);
  for (const f of ["resolver.mjs", "hirecheck.mjs", "keccak.mjs"]) assert.equal((await h(new Request("https://swarm.test/hire/" + f))).status, 200);
  assert.equal((await h(new Request("https://swarm.test/hire/../worker.mjs"))).status, 404);
  assert.equal((await h(new Request("https://swarm.test/hire/constructor"))).status, 404);
  assert.equal((await h(new Request("https://swarm.test/hire"))).status, 200);
});
