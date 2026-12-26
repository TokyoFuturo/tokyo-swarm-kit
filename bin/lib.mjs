// One-command start and swarm launcher (logic). Makes wallets for the HOLDER on the holder's machine.
// Keys: written once to a file only the holder can read (mode 0600, never overwritten), never printed, never sent anywhere.
// Nothing here sends a transaction. Funding is done by the holder from their own wallet; this prints exactly who to fund and how much.
import { Wallet } from "ethers";
import { mkdirSync, writeFileSync, existsSync, readFileSync, chmodSync } from "node:fs";
import { join, resolve as pathResolve } from "node:path";
import { usdgUnits, usdgText, USDG, ERC20_IFACE, CHAIN_ID } from "../lib/chain.mjs";

export const DEFAULTS = { perJobUsdg: "2.5", perDayUsdg: "7.5", totalUsdg: "10" };

/** Split a total budget across members. Each member gets total/N (rounded down to 6 decimals) and limits that never exceed it. */
export function splitBudget({ members, totalUsdg, perJobUsdg = "2.5" }) {
  const n = Math.floor(Number(members));
  if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error("members must be a whole number from 1 to 50");
  const total = usdgUnits(String(totalUsdg)); if (total <= 0n) throw new Error("total must be above zero");
  const each = total / BigInt(n), perJob = usdgUnits(String(perJobUsdg));
  if (each <= 0n) throw new Error("the total is too small for that many members");
  const cap = (a, b) => (a < b ? a : b);
  return Array.from({ length: n }, () => ({ totalUsdg: usdgText(each), perDayUsdg: usdgText(each), perJobUsdg: usdgText(cap(perJob, each)) }));
}

/** Create one wallet file. Refuses to overwrite. Returns the public address only. */
export function makeKeyFile(path, wallet = Wallet.createRandom()) {
  const dir = pathResolve(path, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(path)) throw new Error("a key file already exists at " + path + ": not overwriting it");
  writeFileSync(path, wallet.privateKey + "\n", { mode: 0o600, flag: "wx" });
  try { chmodSync(path, 0o600); } catch { /* best effort on odd filesystems */ }
  return wallet.address;
}

export function mcpConfig({ keyFile, address, budget, ledger = null }) {
  return { mcpServers: { "tokyo-swarm": { command: "node", args: [pathResolve(import.meta.dirname, "../mcp/server.mjs")], env: { SWARM_WALLET: address, SWARM_ALLOW_SEND: "1", TOKYO_KEY_FILE: keyFile, BUDGET_PER_JOB: budget.perJobUsdg, BUDGET_PER_DAY: budget.perDayUsdg, BUDGET_TOTAL: budget.totalUsdg, ...(ledger ? { BUDGET_LEDGER: ledger } : {}) } } } };
}

/** Single wallet start. */
/** Limits must nest: per job <= per day <= total. A small total (e.g. 3) must not keep the default per-day 7.5. */
export function nestBudget(b) {
  const total = usdgUnits(String(b.totalUsdg)), day = usdgUnits(String(b.perDayUsdg)), job = usdgUnits(String(b.perJobUsdg));
  const d = day > total ? total : day, j = job > d ? d : job;
  return { totalUsdg: usdgText(total), perDayUsdg: usdgText(d), perJobUsdg: usdgText(j) };
}
export function initOne({ dir, name = "agent", budget = DEFAULTS }) {
  budget = nestBudget(budget);
  const keyFile = join(dir, name + ".key"), ledger = join(dir, name + ".ledger.json");
  const address = makeKeyFile(keyFile);
  const out = { name, address, keyFile, ledger, budget, fund: { usdg: budget.totalUsdg, note: "Send this much USDG to the address, plus a little ETH for gas, on Robinhood Chain (4663). Fund no more than the budget: the balance is the hard limit." }, mcpConfig: mcpConfig({ keyFile, address, budget, ledger }) };
  writeFileSync(join(dir, name + ".json"), JSON.stringify({ ...out, keyFile: undefined, note: "No key is stored in this file." }, null, 1), { mode: 0o600 });
  return out;
}

/** Swarm of capped member wallets. */
export function initSwarm({ dir, members, totalUsdg, perJobUsdg = "2.5", prefix = "member" }) {
  const split = splitBudget({ members, totalUsdg, perJobUsdg }), list = [];
  split.forEach((b, i) => {
    const name = `${prefix}-${i + 1}`, keyFile = join(dir, name + ".key"), ledger = join(dir, name + ".ledger.json"), address = makeKeyFile(keyFile);
    const cfg = mcpConfig({ keyFile, address, budget: b, ledger }); writeFileSync(join(dir, name + ".mcp.json"), JSON.stringify(cfg, null, 1), { mode: 0o600 });   // names the key FILE path, never the key
    list.push({ name, address, keyFile, ledger, budget: b, mcpConfig: cfg });
  });
  const plan = { createdFor: "the holder", chainId: CHAIN_ID, token: USDG, members: list.map(m => ({ name: m.name, address: m.address, fundUsdg: m.budget.totalUsdg, limits: m.budget, keyFile: m.keyFile, ledger: m.ledger })), totalFundUsdg: usdgText(list.reduce((s, m) => s + usdgUnits(m.budget.totalUsdg), 0n)), note: "No keys in this file. Fund each address with its amount of USDG plus a little ETH for gas. Each member can only spend its own balance, and its own limits are checked before it signs." };
  writeFileSync(join(dir, "swarm.json"), JSON.stringify(plan, null, 1), { mode: 0o600 });
  return { plan, members: list };
}

/** Read-only status: USDG and ETH balance per member plus its local spend record. provider needs call() and getBalance(). */
export async function swarmStatus({ dir, provider }) {
  const plan = JSON.parse(readFileSync(join(dir, "swarm.json"), "utf8")), rows = [];
  for (const m of plan.members) {
    let usdg = null, eth = null, err = null;
    try {
      usdg = BigInt(await provider.call({ to: USDG, data: ERC20_IFACE.encodeFunctionData("balanceOf", [m.address]) }));
      eth = await provider.getBalance(m.address);
    } catch (e) { err = String(e && e.message || e).slice(0, 120); }
    let spent = null, jobs = null;
    if (existsSync(m.ledger)) { try { const l = JSON.parse(readFileSync(m.ledger, "utf8")); const es = (l.entries || []).filter(e => e.kind === "post" && ["reserved", "confirmed", "unknown"].includes(e.state)); spent = usdgText(es.reduce((s, e) => s + BigInt(String(e.total).replace(/n$/, "")), 0n)); jobs = es.length; } catch { err = "ledger unreadable"; } }
    rows.push({ name: m.name, address: m.address, planUsdg: m.fundUsdg, balanceUsdg: usdg == null ? null : usdgText(usdg), funded: usdg == null ? null : usdg >= usdgUnits(m.fundUsdg), hasGas: eth == null ? null : BigInt(eth) > 0n, spentUsdg: spent, jobsPosted: jobs, ...(err ? { error: err } : {}) });
  }
  return { ok: true, members: rows, note: "Balances are read from the chain now. 'funded' means the USDG balance covers the planned amount." };
}
