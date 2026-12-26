// Local fork test: runs the budget wallet against the REAL JobBoardV2 and USDG code on a local anvil fork of Robinhood Chain.
// Needs network (to read chain state and ask Tokyo's Worker to prepare an unsigned post) and Foundry's anvil. Spends nothing real: the wallet is a throwaway made here and funded only on the local fork.
//   node test/fork.mjs
import { spawn } from "node:child_process";
import { JsonRpcProvider, Wallet, AbiCoder, keccak256, zeroPadValue, toBeHex } from "ethers";
import assert from "node:assert/strict";
import { RPC, USDG, BOARD, ERC20_IFACE, BOARD_IFACE, jobText, usdgUnits, verifyPostReceipt, verifyPaid } from "../lib/chain.mjs";
import { createTokyo } from "../lib/tokyo.mjs";
import { createBudgetWallet } from "../budget-wallet/budget.mjs";

const PORT = 18745, anvil = spawn("anvil", ["--fork-url", RPC, "--port", String(PORT), "--silent", "--no-rate-limit"], { stdio: "ignore" });
const done = code => { anvil.kill(); process.exit(code); };
process.on("SIGINT", () => done(1));
try {
  const local = new JsonRpcProvider(`http://127.0.0.1:${PORT}`, 4663, { staticNetwork: true });
  for (let i = 0; i < 60; i++) { try { await local.getBlockNumber(); break; } catch { await new Promise(r => setTimeout(r, 500)); } }
  console.log("fork block", await local.getBlockNumber());
  const w = Wallet.createRandom().connect(local);                         // throwaway, local fork only
  await local.send("anvil_setBalance", [w.address, "0x" + (10n ** 18n).toString(16)]);
  // give the throwaway 10 USDG on the fork: find the balance slot by trying mapping layouts
  const want = usdgUnits("10"); let slotFound = null;
  const candidates = [...Array(12).keys()].map(n => BigInt(n)).concat([0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n - 0n]);
  for (const base of candidates) {
    const slot = keccak256(AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [w.address, base]));
    await local.send("anvil_setStorageAt", [USDG, slot, zeroPadValue(toBeHex(want), 32)]);
    const bal = BigInt(await local.call({ to: USDG, data: ERC20_IFACE.encodeFunctionData("balanceOf", [w.address]) }));
    if (bal === want) { slotFound = base; break; }
  }
  assert.ok(slotFound !== null, "could not find the USDG balance slot on the fork");
  console.log("USDG balance slot", slotFound.toString(16).slice(0, 12));

  const tokyo = createTokyo();
  const params = jobText({ title: "Fork test: read a block", detail: "Local fork test of the Swarm Kit. Read the latest block and report its number.", brief: "One line." });
  const prepared = await tokyo.prepareBoardPost({ wallet: w.address, params, rewardUsdg: "2", days: 1 });   // live Worker, read only
  console.log("worker prepared:", prepared.ok, prepared.plain);
  const bw = createBudgetWallet({ signer: w, provider: local, policy: { perJobUsdg: "2.5", perDayUsdg: "5", totalUsdg: "5" }, waitMs: 300, waitTries: 20 });
  const r = await bw.postJob({ prepared, params, rewardUsdg: "2" });
  console.log("postJob:", JSON.stringify(r));
  assert.equal(r.ok, true, "post must be confirmed by the Posted event");
  // independent re-verification of the same receipt, and negative checks against the real receipt
  const v = await verifyPostReceipt(local, r.tx, { poster: w.address, params, rewardUnits: usdgUnits("2") }); assert.equal(v.ok, true); assert.equal(v.job, r.job);
  assert.equal((await verifyPostReceipt(local, r.tx, { poster: w.address, params, rewardUnits: usdgUnits("3") })).ok, false, "wrong reward must not verify");
  assert.equal((await verifyPostReceipt(local, r.tx, { poster: Wallet.createRandom().address, params, rewardUnits: usdgUnits("2") })).ok, false, "wrong poster must not verify");
  assert.equal((await verifyPostReceipt(local, r.tx, { poster: w.address, params: { ...params, t: "other" }, rewardUnits: usdgUnits("2") })).ok, false, "wrong text must not verify");
  const bal = BigInt(await local.call({ to: USDG, data: ERC20_IFACE.encodeFunctionData("balanceOf", [w.address]) }));
  assert.equal(bal, usdgUnits("10") - usdgUnits("2.1"), "escrow plus fee left the wallet");
  assert.equal((await verifyPaid(local, r.job)).paid, false);
  console.log("status", JSON.stringify(bw.status()));
  // limit test on the real chain: another 2 fits the day (4.2 <= 5) but a third does not
  const p2 = await tokyo.prepareBoardPost({ wallet: w.address, params: { ...params, t: "Fork test 2" }, rewardUsdg: "2", days: 1 });
  assert.equal((await bw.postJob({ prepared: p2, params: { ...params, t: "Fork test 2" }, rewardUsdg: "2" })).ok, true);
  const p3 = await tokyo.prepareBoardPost({ wallet: w.address, params: { ...params, t: "Fork test 3" }, rewardUsdg: "2", days: 1 });
  await assert.rejects(bw.postJob({ prepared: p3, params: { ...params, t: "Fork test 3" }, rewardUsdg: "2" }), /OVER LIMIT/);
  console.log("FORK TEST PASSED");
  done(0);
} catch (e) { console.error("FORK TEST FAILED:", e && e.stack || e); done(1); }
