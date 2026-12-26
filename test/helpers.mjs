import { Wallet, keccak256, toUtf8Bytes } from "ethers";
import { BOARD, USDG, BOARD_IFACE, ERC20_IFACE, canon, textHash, usdgUnits, totalWithFee } from "../lib/chain.mjs";

/** What prepare_board_post returns (shape read from the live tool on 25 Dec), built locally. */
export function preparedPost(params, rewardUsdg, { days = 2, needApprove = true, tamper = {} } = {}) {
  const reward = usdgUnits(rewardUsdg), total = totalWithFee(reward);
  const data = BOARD_IFACE.encodeFunctionData("post", [tamper.token || USDG, tamper.kind ?? 255, tamper.hash || textHash(canon(params)), tamper.reward ?? reward, days * 86400]);
  const aAmt = tamper.approveAmount ?? total;
  const aData = ERC20_IFACE.encodeFunctionData("approve", [tamper.spender || BOARD, aAmt]);
  return { ok: true, chainId: tamper.chainId ?? 4663, to: tamper.to || BOARD.toLowerCase(), data, value: tamper.value || "0x0",
    approvals: needApprove ? [{ token: USDG.toLowerCase(), spender: (tamper.spender || BOARD).toLowerCase(), amount: String(aAmt), needed: true, tx: { to: USDG.toLowerCase(), data: aData, value: "0x0" } }] : [] };
}
export function postedLog({ id = 1, poster, reward, params, kind = 255, token = USDG, to = BOARD }) {
  const ev = BOARD_IFACE.getEvent("Posted");
  const l = BOARD_IFACE.encodeEventLog(ev, [id, poster, kind, reward, 9999999999, textHash(canon(params)), token]);
  return { address: to, topics: l.topics, data: l.data, transactionHash: "0x" + "ab".repeat(32) };
}
/** A fake chain: signer + provider that agree. Receipts appear instantly unless `hold` is set. */
export function fakeChain({ status = 1, hold = false, postedOverride = null, throwOnPost = false } = {}) {
  const wallet = Wallet.createRandom();   // a throwaway key made for this test only
  const sent = [], receipts = new Map(), logsStore = [];
  let nonce = 0;
  const signer = { address: wallet.address, getAddress: async () => wallet.address,
    async sendTransaction(tx) {
      const hash = keccak256(toUtf8Bytes("tx" + (++nonce) + tx.data)); sent.push({ ...tx, hash });
      let isPost = false; try { isPost = BOARD_IFACE.parseTransaction({ data: tx.data }).name === "post"; } catch {}
      if (isPost && throwOnPost) { if (!hold) receipts.set(hash, { status: 1, logs: [], blockNumber: 5 }); throw new Error("rpc timeout after accept"); }
      if (!hold) {
        const logs = [];
        if (isPost && status === 1) { const d = BOARD_IFACE.parseTransaction({ data: tx.data }); logs.push(postedOverride || postedLogFrom(wallet.address, d)); }
        receipts.set(hash, { status, logs, blockNumber: 5, to: tx.to });
      }
      return { hash };
    } };
  const provider = { async getTransactionReceipt(h) { return receipts.get(h) || null; }, async getLogs(f) { return logsStore.filter(l => String(l.topics[0]) === String(f.topics[0]) && String(l.topics[1]) === String(f.topics[1])); } };
  return { wallet, signer, provider, sent, receipts, logsStore };
}
function postedLogFrom(poster, d) {
  const [token, kind, hash, reward] = d.args;
  const ev = BOARD_IFACE.getEvent("Posted");
  const l = BOARD_IFACE.encodeEventLog(ev, [7, poster, kind, reward, 9999999999, hash, token]);
  return { address: BOARD, topics: l.topics, data: l.data, transactionHash: "0x" + "cd".repeat(32) };
}
export const P = { title: "Read the latest block", detail: "Read the latest block on Robinhood Chain and report its number and hash.", brief: "One line: block number and hash." };
