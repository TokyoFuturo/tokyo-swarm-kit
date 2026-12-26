#!/usr/bin/env node
// Budget wallet CLI. Read-only helper: shows the limits and what is spent, and prints the address to fund. It never prints a key.
//   TOKYO_KEY_FILE=/path/to/your.key node budget-wallet/cli.mjs status [--ledger file.json] [--per 5 --day 20 --total 50]
import { JsonRpcProvider } from "ethers";
import { RPC } from "../lib/chain.mjs";
import { createBudgetWallet, makeLedger } from "./budget.mjs";
import { fromKeyFile, fromEnvVar } from "./keysource.mjs";
const a = process.argv.slice(2), cmd = a[0] || "status", opt = k => { const i = a.indexOf("--" + k); return i > 0 ? a[i + 1] : undefined; };
const provider = new JsonRpcProvider(RPC, 4663, { staticNetwork: true });
const signer = process.env.TOKYO_KEY_FILE ? fromKeyFile(process.env.TOKYO_KEY_FILE, provider) : fromEnvVar("TOKYO_AGENT_KEY", provider);
const w = createBudgetWallet({ signer, provider, policy: { perJobUsdg: opt("per") ?? "5", perDayUsdg: opt("day") ?? "20", totalUsdg: opt("total") ?? "50" }, ledger: makeLedger(opt("ledger") || null) });
if (cmd === "status") console.log(JSON.stringify(w.status(), null, 2));
else if (cmd === "ledger") console.log(JSON.stringify(w.ledger.entries(), (k, v) => typeof v === "bigint" ? v.toString() : v, 2));
else console.log("commands: status | ledger. Posting and approving are done through the library or the MCP server, which show every call before it is sent.");
