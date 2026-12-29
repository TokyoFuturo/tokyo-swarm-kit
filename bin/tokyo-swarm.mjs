#!/usr/bin/env node
// tokyo-swarm: one-command start for a single agent or a swarm. Makes wallets for YOU on YOUR machine. Never prints a key. Sends nothing.
//   node bin/tokyo-swarm.mjs start  [--dir ~/.tokyo-swarm] [--name agent] [--total 10 --per-job 2.5]
//   node bin/tokyo-swarm.mjs swarm  --members 5 --total 25 [--dir ~/.tokyo-swarm/team] [--per-job 2.5]
//   node bin/tokyo-swarm.mjs status [--dir ~/.tokyo-swarm/team]       (reads balances from the chain)
//   node bin/tokyo-swarm.mjs review [--dir ~/.tokyo-swarm/team]       (every member: what is waiting on YOU and when its 72 h window ends; exit code 2 when something needs a decision, so a scheduler can alert)
import { homedir } from "node:os";
import { join } from "node:path";
import { JsonRpcProvider } from "ethers";
import { RPC, CHAIN_ID } from "../lib/chain.mjs";
import { readdirSync, existsSync } from "node:fs";
import { DEFAULTS, initOne, initSwarm, swarmStatus } from "./lib.mjs";
import { makeLedger } from "../budget-wallet/budget.mjs";
import { fromKeyFile } from "../budget-wallet/keysource.mjs";
import { createTokyo } from "../lib/tokyo.mjs";
import { reviewQueue } from "../lib/review.mjs";

const a = process.argv.slice(2), cmd = a[0], opt = (k, d) => { const i = a.indexOf("--" + k); return i > 0 ? a[i + 1] : d; };
const dir = opt("dir", join(homedir(), ".tokyo-swarm", cmd === "swarm" || cmd === "review" && existsSync(join(homedir(), ".tokyo-swarm", "team")) ? "team" : ""));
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
  } else if (cmd === "review") {
    const provider = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true }), tokyo = createTokyo(), rows = [], notes = [];
    for (const f of readdirSync(dir).filter(x => x.endsWith(".ledger.json")).sort()) {
      const name = f.slice(0, -".ledger.json".length), keyFile = join(dir, name + ".key"); let token = null;
      if (existsSync(keyFile)) { try { token = (await tokyo.signIn(fromKeyFile(keyFile, provider))).token; } catch (e) { notes.push(`${name}: could not sign in to read delivered text (${String(e.message).slice(0, 80)})`); } }
      const deliveredText = async job => { if (!token) return null; const d = await tokyo.delivered(token, job); return d && d.ok !== false ? String(d.text && d.text.untrustedText != null ? d.text.untrustedText : d.text || "") : null; };
      rows.push(...await reviewQueue({ provider, entries: makeLedger(join(dir, f)).entries(), deliveredText, who: name }));
    }
    const due = rows.filter(r => !["none", "wait"].includes(r.action));
    for (const r of rows) console.log(`${r.wallet}  job ${r.job}  ${r.status}${r.action && !["none", "wait"].includes(r.action) ? `  ->  ${r.action}${r.rejectBeforeUtc ? `  (reject before ${r.rejectBeforeUtc}, ${r.hoursLeft} h left${r.urgent ? ", URGENT" : ""})` : ""}` : r.note ? `  (${r.note})` : ""}`);
    for (const n of notes) console.log("note: " + n);
    if (!rows.length) console.log("Nothing is waiting: no confirmed, unsettled jobs in " + dir);
    else if (due.length) console.log(`\n${due.length} job(s) need a decision. An unread delivery that is left alone is paid to the worker when its window closes. Reject with swarm_reject, or read the text and approve.`);
    process.exit(due.length ? 2 : 0);
  } else console.log("commands: start | swarm | status | review   (see the header of this file)");
} catch (e) { console.error("Stopped: " + e.message); process.exit(1); }
