#!/usr/bin/env node
// Swarm Kit MCP server (stdio, newline-delimited JSON-RPC, MCP 2024-11-05). Tool logic lives in core.mjs.
// Default is READ + UNSIGNED: it prepares and checks calls and returns them for the holder's own wallet to sign.
// Sending is OFF unless SWARM_ALLOW_SEND=1 AND the holder supplies a key through TOKYO_KEY_FILE or TOKYO_AGENT_KEY (their process, their file; never printed or stored).
// With sending on, everything goes through the budget wallet: limits (BUDGET_PER_JOB / BUDGET_PER_DAY / BUDGET_TOTAL USDG) are checked before signing,
// and a payment counts only once the chain receipt or board event is read back. A pasted transaction hash is never accepted as proof.
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { JsonRpcProvider } from "ethers";
import { RPC, CHAIN_ID } from "../lib/chain.mjs";
import { createTokyo } from "../lib/tokyo.mjs";
import { createBudgetWallet, makeLedger } from "../budget-wallet/budget.mjs";
import { fromKeyFile, fromEnvVar } from "../budget-wallet/keysource.mjs";
import { makeSwarmServer, handle, TOOLS } from "./core.mjs";
export { makeSwarmServer, handle, TOOLS };

async function main() {
  const provider = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true }), tokyo = createTokyo();
  const allowSend = process.env.SWARM_ALLOW_SEND === "1";
  let signer = null, wallet = null;
  if (allowSend) {
    signer = process.env.TOKYO_KEY_FILE ? fromKeyFile(process.env.TOKYO_KEY_FILE, provider) : fromEnvVar("TOKYO_AGENT_KEY", provider);
    wallet = createBudgetWallet({ signer, provider, policy: { perJobUsdg: process.env.BUDGET_PER_JOB || "2.5", perDayUsdg: process.env.BUDGET_PER_DAY || "7.5", totalUsdg: process.env.BUDGET_TOTAL || "10" }, ledger: makeLedger(process.env.BUDGET_LEDGER || null) });
  }
  const server = makeSwarmServer({ tokyo, provider, wallet, signer, address: process.env.SWARM_WALLET || null, allowSend });
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async line => {
    let m; try { m = JSON.parse(line); } catch { return; }
    const result = await handle(server, m);
    if (m.id === undefined || m.id === null) return;
    process.stdout.write(JSON.stringify(result === undefined ? { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } } : { jsonrpc: "2.0", id: m.id, result }) + "\n");
  });
}
let direct = false; try { direct = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { /* imported */ }
if (direct) main();
