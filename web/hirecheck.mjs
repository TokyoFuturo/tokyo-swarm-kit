// Browser-safe checks for the hire page: decode the UNSIGNED calls and the chain receipts by hand (no outside libraries), so the page
// verifies what the Worker sends instead of trusting it. Same rules as lib/chain.mjs; test/web.test.mjs proves they agree.
import { keccak256Text } from "./keccak.mjs";
export const CHAIN_ID = 4663, BOARD = "0x77d33320f782be4d84c7931f102d99228beff5c4", USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168", RPC = "https://rpc.mainnet.chain.robinhood.com";
export const SEL = { post: "0x380cff59", erc20Approve: "0x095ea7b3", approveJob: "0xb759f954" };
export const TOPIC = { Posted: "0xba8d5f25bd71a2b4b87e7015b74d331c010c4bae3e078592921e67729c2b7780", Delivered: "0x54efdaa895abc3bfcd1bf57357b53f577e32ccfca9572ec1ef0d1879e89abf98", Paid: "0x59e5c638e8e7ab669e805847b18203cf00e4ab4d0688c3da8e486aba4cc4fed2" };   // Posted(uint256,address,uint8,uint256,uint64,bytes32,address), checked against ethers in tests
const lc = s => String(s || "").toLowerCase();
const words = data => { const h = lc(data).slice(10); const out = []; for (let i = 0; i + 64 <= h.length; i += 64) out.push(h.slice(i, i + 64)); return out; };
const addrOf = w => "0x" + w.slice(24), big = w => BigInt("0x" + w);
export const canon = o => JSON.stringify(Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1))));
export const toUnits = v => { const s = String(v).trim(); if (!/^\d{1,9}(\.\d{1,6})?$/.test(s)) throw new Error("amount must be a USDG number with at most 6 decimals"); const [w, f = ""] = s.split("."); return BigInt(w) * 1000000n + BigInt((f + "000000").slice(0, 6)); };
export const fmt = u => { const b = BigInt(u), w = b / 1000000n, f = (b % 1000000n).toString().padStart(6, "0").replace(/0+$/, ""); return f ? `${w}.${f}` : `${w}`; };
export const withFee = r => BigInt(r) + (BigInt(r) * 500n) / 10000n;

/** Check the prepared post. Throws REFUSED on any difference from what was asked. Returns the two calls to hand to the wallet. */
export function checkPrepared(p, { params, rewardUnits }) {
  const hash = keccak256Text(canon(params)), reward = BigInt(rewardUnits);
  if (!p || p.ok === false) throw new Error("REFUSED: the Worker did not prepare the job: " + (p && (p.error || p.message) || "no answer"));
  if (Number(p.chainId) !== CHAIN_ID) throw new Error("REFUSED: wrong chain");
  if (lc(p.to) !== BOARD) throw new Error("REFUSED: the call is not to the Tokyo job board");
  if (p.value && BigInt(p.value) !== 0n) throw new Error("REFUSED: the call carries ETH");
  if (lc(p.data).slice(0, 10) !== SEL.post) throw new Error("REFUSED: the data is not post(...)");
  const w = words(p.data); if (w.length !== 5) throw new Error("REFUSED: unexpected post data");
  if (addrOf(w[0]) !== USDG) throw new Error("REFUSED: not paid in USDG");
  if (big(w[1]) !== 255n) throw new Error("REFUSED: not a report job");
  if ("0x" + w[2] !== hash) throw new Error("REFUSED: the text hash is not the hash of the job text shown");
  if (big(w[3]) !== reward) throw new Error("REFUSED: the reward is not the one you confirmed");
  if (big(w[4]) < 86400n || big(w[4]) > 604800n) throw new Error("REFUSED: duration is not 1 to 7 days");
  const calls = [];
  for (const ap of p.approvals || []) {
    if (!ap.needed) continue;
    const t = ap.tx || {}, aw = words(t.data || "0x");
    if (lc(t.to) !== USDG || lc(String(t.data).slice(0, 10)) !== SEL.erc20Approve || aw.length !== 2 || addrOf(aw[0]) !== BOARD || big(aw[1]) <= 0n || big(aw[1]) > withFee(reward) || (t.value && BigInt(t.value) !== 0n)) throw new Error("REFUSED: the approval is not an exact USDG approval to the job board for at most reward plus fee");
    calls.push({ label: `Approve ${fmt(big(aw[1]))} USDG to the job board`, tx: { to: t.to, data: t.data, value: "0x0" } });
  }
  calls.push({ label: `Post the job (${fmt(reward)} USDG reward held in escrow)`, tx: { to: p.to, data: p.data, value: "0x0" } });
  return { hash, calls, totalUnits: withFee(reward) };
}
export function checkApprovePrepared(p, job) {
  if (!p || p.ok === false) throw new Error("REFUSED: not prepared: " + (p && (p.error || p.message) || "no answer"));
  if (Number(p.chainId) !== CHAIN_ID || lc(p.to) !== BOARD || (p.value && BigInt(p.value) !== 0n)) throw new Error("REFUSED: wrong chain, target or value");
  const w = words(p.data);
  if (lc(p.data).slice(0, 10) !== SEL.approveJob || w.length !== 1 || big(w[0]) !== BigInt(job)) throw new Error(`REFUSED: the data is not approve(${job})`);
  return { label: `Approve job ${job}: pay the worker from escrow`, tx: { to: p.to, data: p.data, value: "0x0" } };
}
/** Read a Posted event from a receipt. Returns { ok, job } only if status is 1 and poster, token, reward, kind and hash all match. A hash typed or pasted by anyone is only a lookup key: it proves nothing until this passes. */
export function matchPostedReceipt(receipt, { poster, params, rewardUnits }) {
  if (!receipt) return { ok: false, pending: true };
  if (BigInt(receipt.status) !== 1n) return { ok: false, error: "reverted" };
  const want = keccak256Text(canon(params));
  for (const l of receipt.logs || []) {
    if (lc(l.address) !== BOARD || lc(l.topics[0]) !== TOPIC.Posted) continue;
    const w = words("0x00000000" + String(l.data).slice(2));   // words() skips a 4-byte selector, so pad one
    const ok = lc("0x" + l.topics[2].slice(26)) === lc(poster) && big(w[0]) === 255n && big(w[1]) === BigInt(rewardUnits) && "0x" + w[3] === want && addrOf(w[4]) === USDG;
    if (ok) return { ok: true, job: Number(BigInt(l.topics[1])) };
  }
  return { ok: false, error: "no_matching_post" };
}
