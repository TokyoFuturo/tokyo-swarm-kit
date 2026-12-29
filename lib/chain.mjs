// Shared chain facts and checks for the Swarm Kit. Pure functions plus read-only chain reads. Nothing here signs or sends.
// Rule: a payment or a job is "real" only when THIS code has read it from a chain receipt or log and every field matches what we expected.
// A transaction hash alone, pasted or not, proves nothing: verifyPostReceipt() decodes the receipt and compares poster, token, reward and text hash.
import { Interface, keccak256, toUtf8Bytes, getAddress } from "ethers";

export const CHAIN_ID = 4663;
export const RPC = "https://rpc.mainnet.chain.robinhood.com";
export const BOARD = "0x77D33320f782Be4D84c7931F102D99228Beff5C4";
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
export const USDG_DECIMALS = 6n;
export const FEE_BPS = 500n;                 // the board's fee today (5%); the unsigned tool shows the exact approval and we compare against it
export const KIND_REPORT = 255;
export const SITE = "https://agents.tokyofuturo.xyz";

export const BOARD_IFACE = new Interface([
  "function post(address token, uint8 kind, bytes32 params, uint256 reward, uint64 duration)",
  "function approve(uint256 id)",
  "function reject(uint256 id, bytes32 reason)",
  "function jobOf(uint256 id) view returns (tuple(address poster, address worker, uint256 reward, uint256 bond, uint64 created, uint64 deadline, uint64 deliveredAt, uint8 kind, uint8 status, bytes32 params, bytes32 deliverable, address token))",
  "function accept(uint256 id, uint64 voucherDeadline, bytes sig)",
  "function deliver(uint256 id, bytes32 deliverable)",
  "event Posted(uint256 indexed id, address indexed poster, uint8 kind, uint256 reward, uint64 deadline, bytes32 params, address token)",
  "event Accepted(uint256 indexed id, address indexed worker, uint256 bond)",
  "event Delivered(uint256 indexed id, address indexed worker, bytes32 deliverable)",
  "event Paid(uint256 indexed id, address indexed worker, uint256 reward, uint256 bond)",
]);
export const ERC20_IFACE = new Interface(["function approve(address spender, uint256 amount) returns (bool)", "function balanceOf(address) view returns (uint256)"]);

export const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** "2" or 2 or "1.5" -> 6-decimal units as bigint. Refuses more than 6 decimals, negatives, junk. */
export function usdgUnits(v) {
  const s = String(v).trim();
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(s)) throw new Error("amount must be a plain USDG number with at most 6 decimals: " + s);
  const [w, f = ""] = s.split(".");
  return BigInt(w) * 10n ** USDG_DECIMALS + BigInt((f + "000000").slice(0, 6));
}
export const usdgText = u => { const b = BigInt(u), w = b / 10n ** USDG_DECIMALS, f = (b % 10n ** USDG_DECIMALS).toString().padStart(6, "0").replace(/0+$/, ""); return f ? `${w}.${f}` : `${w}`; };
export const feeOf = reward => (BigInt(reward) * FEE_BPS) / 10000n;
export const totalWithFee = reward => BigInt(reward) + feeOf(reward);

/** The job text a poster commits to: keys t, d, brief (and s), sorted, no spaces. Same canonical form the Worker hashes. */
export function jobText({ title, detail, brief, sector }) {
  const o = { t: String(title || "").trim(), d: String(detail || "").trim(), brief: String(brief || "").trim() };
  if (sector) o.s = String(sector).trim();
  if (!o.t || !o.d || !o.brief) throw new Error("title, detail and brief are needed");
  if (o.t.length > 80 || o.d.length > 600 || o.brief.length > 300) throw new Error("title max 80, detail max 600, brief max 300 characters");
  if (/https?:\/\/|www\./i.test(o.t + o.d + o.brief)) throw new Error("job text must not contain links");
  return o;
}
export const canon = o => JSON.stringify(Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1))));
export const textHash = text => keccak256(toUtf8Bytes(text));

/** Check an UNSIGNED prepare_board_reject answer: reject(job, keccak256(reason)) on the Tokyo board, nothing else. */
export function checkRejectPrepared(p, { job, reason }) {
  if (!p || p.ok === false) throw new Error("REFUSED: the Worker did not prepare the rejection: " + String(p && (p.error || p.message) || "no answer"));
  if (Number(p.chainId) !== CHAIN_ID) throw new Error("REFUSED: wrong chain");
  if (!same(p.to, BOARD)) throw new Error("REFUSED: not to the Tokyo job board");
  if (p.value && BigInt(p.value) !== 0n) throw new Error("REFUSED: the call carries ETH");
  let dec; try { dec = BOARD_IFACE.parseTransaction({ data: p.data }); } catch { dec = null; }
  if (!dec || dec.name !== "reject" || Number(dec.args[0]) !== Number(job)) throw new Error(`REFUSED: the prepared data is not reject(${job}, ...)`);
  if (String(dec.args[1]).toLowerCase() !== textHash(reason).toLowerCase()) throw new Error("REFUSED: the reason hash in the call is not the hash of the reason you gave");
  return { to: getAddress(p.to), data: p.data, value: 0n };
}

/**
 * Check an UNSIGNED prepare_board_post answer against what we asked for, before anything is sent.
 * Throws "REFUSED: ..." on any mismatch. Returns { reward, total, duration, approval } (approval = the decoded approve we may send, or null if allowance already covers it).
 */
export function checkPostPrepared(p, { params, rewardUnits, maxUnits = null }) {
  const reward = BigInt(rewardUnits), canonText = canon(params), hash = textHash(canonText);
  if (!p || p.ok === false) throw new Error("REFUSED: the Worker did not prepare the job: " + String(p && (p.error || p.message) || "no answer"));
  if (Number(p.chainId) !== CHAIN_ID) throw new Error("REFUSED: wrong chain in the prepared transaction");
  if (!same(p.to, BOARD)) throw new Error("REFUSED: the prepared call is not to the Tokyo job board");
  if (p.value && BigInt(p.value) !== 0n) throw new Error("REFUSED: the call carries ETH");
  let dec; try { dec = BOARD_IFACE.parseTransaction({ data: p.data }); } catch { dec = null; }
  if (!dec || dec.name !== "post") throw new Error("REFUSED: the prepared data is not post(...)");
  const [token, kind, ph, rw, dur] = dec.args;
  if (!same(token, USDG)) throw new Error("REFUSED: the job would be paid in a token other than USDG");
  if (Number(kind) !== KIND_REPORT) throw new Error("REFUSED: not a report job");
  if (String(ph).toLowerCase() !== hash.toLowerCase()) throw new Error("REFUSED: the prepared text hash is not the hash of the job text we showed");
  if (BigInt(rw) !== reward) throw new Error("REFUSED: the prepared reward is not the reward we asked for");
  if (maxUnits != null && BigInt(rw) > BigInt(maxUnits)) throw new Error("REFUSED: the reward is above the cap");
  if (BigInt(dur) < 86400n || BigInt(dur) > 604800n) throw new Error("REFUSED: duration is not 1 to 7 days");
  let approval = null;
  for (const ap of p.approvals || []) {
    if (!ap.needed) continue;
    if (!same(ap.token, USDG) || !same(ap.spender, BOARD)) throw new Error("REFUSED: an approval is not USDG to the job board");
    const amt = BigInt(ap.amount);
    if (amt <= 0n || amt > totalWithFee(reward)) throw new Error("REFUSED: an approval is zero or above reward plus fee");
    const tx = ap.tx; if (!tx || !same(tx.to, USDG) || (tx.value && BigInt(tx.value) !== 0n)) throw new Error("REFUSED: the approval call is not a plain call to USDG");
    let d2; try { d2 = ERC20_IFACE.parseTransaction({ data: tx.data }); } catch { d2 = null; }
    if (!d2 || d2.name !== "approve" || !same(d2.args[0], BOARD) || BigInt(d2.args[1]) !== amt) throw new Error("REFUSED: the approval data does not match the amount shown");
    approval = { to: getAddress(tx.to), data: tx.data, value: 0n, amount: amt };
  }
  return { reward, total: totalWithFee(reward), duration: Number(dur), paramsHash: hash, canonicalText: canonText, approval, post: { to: getAddress(p.to), data: p.data, value: 0n } };
}

/** Check an unsigned prepare_board_approve answer: approve(job) on the board, no value. */
export function checkApprovePrepared(p, { job }) {
  if (!p || p.ok === false) throw new Error("REFUSED: the Worker did not prepare the approval: " + String(p && (p.error || p.message) || "no answer"));
  if (Number(p.chainId) !== CHAIN_ID) throw new Error("REFUSED: wrong chain");
  if (!same(p.to, BOARD)) throw new Error("REFUSED: not to the Tokyo job board");
  if (p.value && BigInt(p.value) !== 0n) throw new Error("REFUSED: the call carries ETH");
  let dec; try { dec = BOARD_IFACE.parseTransaction({ data: p.data }); } catch { dec = null; }
  if (!dec || dec.name !== "approve" || Number(dec.args[0]) !== Number(job)) throw new Error(`REFUSED: the prepared data is not approve(${job})`);
  return { to: getAddress(p.to), data: p.data, value: 0n };
}

/**
 * Verify a post on chain. provider needs getTransactionReceipt (ethers provider or any object with it).
 * We do NOT trust the hash: we require status 1, the log to come from the board, and poster, token, reward, kind and text hash to equal what we expected.
 */
export async function verifyPostReceipt(provider, txHash, { poster, params, rewardUnits }) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(txHash))) return { ok: false, error: "bad_hash" };
  const r = await provider.getTransactionReceipt(txHash);
  if (!r) return { ok: false, error: "not_mined_yet", pending: true };
  if (Number(r.status) !== 1) return { ok: false, error: "reverted" };
  const want = textHash(canon(params));
  for (const l of r.logs || []) {
    if (!same(l.address, BOARD)) continue;
    let e; try { e = BOARD_IFACE.parseLog({ topics: [...l.topics], data: l.data }); } catch { e = null; }
    if (!e || e.name !== "Posted") continue;
    const ok = same(e.args.poster, poster) && same(e.args.token, USDG) && BigInt(e.args.reward) === BigInt(rewardUnits) && Number(e.args.kind) === KIND_REPORT && String(e.args.params).toLowerCase() === want.toLowerCase();
    if (ok) return { ok: true, job: Number(e.args.id), reward: BigInt(e.args.reward), deadline: Number(e.args.deadline), block: Number(r.blockNumber), tx: txHash };
  }
  return { ok: false, error: "no_matching_post", note: "The receipt has no Posted event from the job board with this poster, token, reward and text hash." };
}

// The chain's RPC refuses log queries over 10M blocks, so reads are chunked. Pass fromBlock = the block the job was posted in (the ledger and Posted receipt carry it);
// without it we look back 9M blocks from the tip, which is enough for recent jobs but NOT for old ones.
export const LOG_CHUNK = 9_000_000;
async function logsFor(provider, name, job, fromBlock) {
  const topic = BOARD_IFACE.getEvent(name).topicHash;
  const idTopic = "0x" + BigInt(job).toString(16).padStart(64, "0");
  const tip = typeof provider.getBlockNumber === "function" ? await provider.getBlockNumber() : null;
  if (tip == null) return provider.getLogs({ address: BOARD, topics: [topic, idTopic], fromBlock: fromBlock || 0, toBlock: "latest" });   // test doubles
  let from = fromBlock != null && fromBlock > 0 ? Number(fromBlock) : Math.max(0, tip - LOG_CHUNK);
  const out = [];
  while (from <= tip) { const to = Math.min(tip, from + LOG_CHUNK - 1); out.push(...await provider.getLogs({ address: BOARD, topics: [topic, idTopic], fromBlock: from, toBlock: to })); from = to + 1; }
  return out;
}
const ZERO32 = "0x" + "00".repeat(32), PAID = 3;
export const STATUS_NAMES = ["open", "accepted", "delivered", "paid", "refunded", "cancelled", "rejected", "reject_pending", "escalated"];
export const REVIEW_WINDOW_S = 72 * 3600;   // the board's review window: the poster may reject until deliveredAt + 72 h, after which the worker can claim the pay by silence
/** Read the board's own record of a job with a plain eth_call (no event logs). null when the id does not exist. */
export async function readJob(provider, job) {
  let raw;
  try { raw = await provider.call({ to: BOARD, data: BOARD_IFACE.encodeFunctionData("jobOf", [BigInt(job)]) }); }
  catch (e) { if (/revert/i.test(String(e && e.message))) return null; throw e; }
  const j = BOARD_IFACE.decodeFunctionResult("jobOf", raw)[0];
  return { poster: j.poster, worker: j.worker, reward: BigInt(j.reward), status: Number(j.status), deliverable: String(j.deliverable), token: j.token, deliveredAt: Number(j.deliveredAt) };
}
/** Has the board paid job `job`? Reads the board's job record (eth_call) when the provider can call, else the Paid event. Never reads a number from a chat or a pasted hash. */
export async function verifyPaid(provider, job, { fromBlock = null } = {}) {
  if (typeof provider.call === "function") {
    const j = await readJob(provider, job);
    if (!j || j.status !== PAID) return { ok: true, paid: false, ...(j ? { status: j.status } : { note: "no such job" }) };
    return { ok: true, paid: true, worker: j.worker, reward: j.reward, token: j.token };
  }
  const logs = await logsFor(provider, "Paid", job, fromBlock);
  if (!logs.length) return { ok: true, paid: false };
  const e = BOARD_IFACE.parseLog({ topics: [...logs[0].topics], data: logs[0].data });
  return { ok: true, paid: true, worker: e.args.worker, reward: BigInt(e.args.reward), tx: logs[0].transactionHash };
}
/** The delivery hash the worker put on chain for `job`, so we only approve text that matches it. */
export async function readDelivered(provider, job, { fromBlock = null } = {}) {
  if (typeof provider.call === "function") {
    const j = await readJob(provider, job);
    if (!j || j.deliverable === ZERO32) return { ok: true, delivered: false };
    return { ok: true, delivered: true, worker: j.worker, hash: j.deliverable };
  }
  const logs = await logsFor(provider, "Delivered", job, fromBlock);
  if (!logs.length) return { ok: true, delivered: false };
  const e = BOARD_IFACE.parseLog({ topics: [...logs[logs.length - 1].topics], data: logs[logs.length - 1].data });
  return { ok: true, delivered: true, worker: e.args.worker, hash: String(e.args.deliverable) };
}
export const deliveryMatches = (onchainHash, text) => String(onchainHash).toLowerCase() === textHash(text).toLowerCase();
