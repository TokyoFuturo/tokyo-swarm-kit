#!/usr/bin/env node
// tokyo-swarm: one-command start for a single agent or a swarm. Makes wallets for YOU on YOUR machine. Never prints a key. Sends nothing.
//   node bin/tokyo-swarm.mjs start  [--dir ~/.tokyo-swarm] [--name agent] [--total 10 --per-job 2.5]
//   node bin/tokyo-swarm.mjs swarm  --members 5 --total 25 [--dir ~/.tokyo-swarm/team] [--per-job 2.5]
//   node bin/tokyo-swarm.mjs status [--dir ~/.tokyo-swarm/team]       (reads balances from the chain)
import { homedir } from "node:os";
import { join } from "node:path";
import { JsonRpcProvider } from "ethers";
import { RPC, CHAIN_ID } from "../lib/chain.mjs";
import { DEFAULTS, initOne, initSwarm, swarmStatus } from "./lib.mjs";

const a = process.argv.slice(2), cmd = a[0], opt = (k, d) => { const i = a.indexOf("--" + k); return i > 0 ? a[i + 1] : d; };
const dir = opt("dir", join(homedir(), ".tokyo-swarm", cmd === "swarm" ? "team" : ""));
try {
  if (cmd === "start") {
    const r = initOne({ dir, name: opt("name", "agent"), budget: { perJobUsdg: opt("per-job", DEFAULTS.perJobUsdg), perDayUsdg: opt("per-day", DEFAULTS.perDayUsdg), totalUsdg: opt("total", DEFAULTS.totalUsdg) } });
    console.log(`Wallet made. Address (public): ${r.address}\nKey file (yours, never printed): ${r.keyFile}\n\nFund it: ${r.fund.usdg} USDG + a little ETH for gas, on Robinhood Chain (4663).\n${r.fund.note}\n\nLimits: ${r.budget.perJobUsdg} USDG per job, ${r.budget.perDayUsdg} per 24 h, ${r.budget.totalUsdg} total. Checked before every signature.\n\nAdd this to your MCP client config:\n${JSON.stringify(r.mcpConfig, null, 2)}\n\nBack the key file up somewhere safe. If it is lost, so is the balance.`);
  } else if (cmd === "swarm") {
    const { plan } = initSwarm({ dir, members: opt("members"), totalUsdg: opt("total"), perJobUsdg: opt("per-job", "2.5") });
    console.log(`Swarm of ${plan.members.length} made in ${dir}. Keys are in the .key files there (yours, never printed).\n`);
    for (const m of plan.members) console.log(`${m.name}  ${m.address}  fund ${m.fundUsdg} USDG (+ a little ETH for gas)`);
    console.log(`\nTotal to fund: ${plan.totalFundUsdg} USDG. Each member can spend only its own balance, within its own limits.\nEach member has a <name>.mcp.json to paste into that agent's MCP client. After funding, run \`node bin/tokyo-swarm.mjs status --dir ${dir}\` after funding.`);
  } else if (cmd === "status") {
    console.log(JSON.stringify(await swarmStatus({ dir, provider: new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true }) }), null, 2));
  } else console.log("commands: start | swarm | status   (see the header of this file)");
} catch (e) { console.error("Stopped: " + e.message); process.exit(1); }
