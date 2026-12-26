#!/usr/bin/env node
// Live runner. Needs YOUR key (never ours) and a parent job your wallet already accepted on chain. Read examples/boss-workers/README.md before running it.
//   TOKYO_KEY_FILE=/path/to/boss.key node examples/boss-workers/run.mjs plan.json [--dry-run]
// plan.json: { "parent": 12345, "subs": [ { "kind": "block", "title": "...", "brief": "...", "rewardUsdg": "1" } ] }
// --dry-run asks the Worker for the rule check and the unsigned calls and checks them against your limits, sending nothing.
import { readFileSync } from "node:fs";
import { JsonRpcProvider } from "ethers";
import { RPC } from "../../lib/chain.mjs";
import { createTokyo } from "../../lib/tokyo.mjs";
import { createBudgetWallet, makeLedger } from "../../budget-wallet/budget.mjs";
import { fromKeyFile, fromEnvVar } from "../../budget-wallet/keysource.mjs";
import { runBoss } from "./boss.mjs";

const args = process.argv.slice(2), planPath = args.find(a => !a.startsWith("--")), dry = args.includes("--dry-run");
if (!planPath) { console.error("usage: node run.mjs plan.json [--dry-run]"); process.exit(2); }
const plan = JSON.parse(readFileSync(planPath, "utf8"));
const provider = new JsonRpcProvider(RPC, 4663, { staticNetwork: true });
const signer = process.env.TOKYO_KEY_FILE ? fromKeyFile(process.env.TOKYO_KEY_FILE, provider) : fromEnvVar("TOKYO_AGENT_KEY", provider);
const tokyo = createTokyo();
const { token } = await tokyo.signIn(signer, { agent: process.env.TOKYO_AGENT_NAME || undefined, agentId: process.env.TOKYO_AGENT_ID ? Number(process.env.TOKYO_AGENT_ID) : undefined });
const wallet = createBudgetWallet({ signer, provider, policy: { perJobUsdg: process.env.BUDGET_PER_JOB || "2.5", perDayUsdg: process.env.BUDGET_PER_DAY || "7.5", totalUsdg: process.env.BUDGET_TOTAL || "10" }, ledger: makeLedger(process.env.BUDGET_LEDGER || null) });
if (dry) {
  for (const s of plan.subs) {
    const sub = await tokyo.prepareSubcontract(token, { parent: plan.parent, specialist: String(s.specialist || ""), reward: s.rewardUsdg, currency: "USDG", title: s.title, brief: s.brief });
    console.log(JSON.stringify({ title: s.title, ok: sub.ok, why: sub.message || sub.error || null, margin: sub.plan && sub.plan.yourMarginUsdg }, null, 1));
  }
  console.log(JSON.stringify(wallet.status(), null, 1)); process.exit(0);
}
const report = await runBoss({ plan, tokyo, wallet, token, bossAddress: signer.address, log: console.log });
console.log(JSON.stringify(report, null, 2));
