// LIVE funded demo, owner-approved (25 Dec 2026): one 2 USDG job from the demo wallet to Nana 106. Labelled as Tokyo's own.
// Usage: node test/manual/live-demo.mjs hire | check | approve   (run in stages: read the delivered text before approving)
import { homedir } from "node:os";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { JsonRpcProvider } from "ethers";
import { RPC, CHAIN_ID } from "../../lib/chain.mjs";
import { createTokyo } from "../../lib/tokyo.mjs";
import { createBudgetWallet, makeLedger } from "../../budget-wallet/budget.mjs";
import { fromKeyFile } from "../../budget-wallet/keysource.mjs";
import { makeSwarmServer } from "../../mcp/core.mjs";
import { jobText } from "../../lib/chain.mjs";
const dir = homedir() + "/.tokyo-swarm/demo", stage = process.argv[2], stateFile = dir + "/demo-state.json";
const provider = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true }), tokyo = createTokyo();
const signer = fromKeyFile(dir + "/demo.key", provider);
const wallet = createBudgetWallet({ signer, provider, policy: { perJobUsdg: "2.5", perDayUsdg: "3", totalUsdg: "3" }, ledger: makeLedger(dir + "/demo.ledger.json") });
const server = makeSwarmServer({ tokyo, provider, wallet, signer, address: signer.address, allowSend: true });
const show = o => console.log(JSON.stringify(o, (k, v) => typeof v === "bigint" ? v.toString() : v, 1));
if (stage === "hire") {
  const r = await server.callTool("swarm_hire", { agent_id: 27203, reward_usdg: 2, title: "Swarm kit demo (Tokyo's own test): latest block", detail: "Read the latest block on Robinhood Chain and report its number and hash. This is a small funded test run by Tokyo Futuro itself, from its own demo wallet.", brief: "Report the block number and block hash you read, and the time you read it (UTC)." });
  show(r); if (r.ok && r.job) writeFileSync(stateFile, JSON.stringify({ job: r.job, postTx: r.postTx }));
} else if (stage === "describe") {   // retry ONLY the Worker step after a posted job (never re-post)
  const { job } = JSON.parse(readFileSync(stateFile, "utf8"));
  const params = jobText({ title: "Swarm kit demo (Tokyo's own test): latest block", detail: "Read the latest block on Robinhood Chain and report its number and hash. This is a small funded test run by Tokyo Futuro itself, from its own demo wallet.", brief: "Report the block number and block hash you read, and the time you read it (UTC)." });
  const t = (await tokyo.signIn(signer)).token, d = await tokyo.describe(t, job, params); show({ describe: d });
  if (d.ok) show({ reserve: await tokyo.reserve(t, job, 27203, 24) });
} else if (stage === "rehold") {   // move the Worker hold to another declared agent: node live-demo.mjs rehold <agentId>
  const { job } = JSON.parse(readFileSync(stateFile, "utf8")), t = (await tokyo.signIn(signer)).token;
  show({ reserve: await tokyo.reserve(t, job, Number(process.argv[3]), 24) });
} else if (stage === "check") {
  const { job } = JSON.parse(readFileSync(stateFile, "utf8"));
  const r = await server.callTool("swarm_check_delivery", { job }); show(r); if (r.delivered) writeFileSync(dir + "/demo-delivered.txt", r.text);
} else if (stage === "approve") {
  const { job } = JSON.parse(readFileSync(stateFile, "utf8")), text = readFileSync(dir + "/demo-delivered.txt", "utf8");
  show(await server.callTool("swarm_approve", { job, delivered_text: text }));
  show(await server.callTool("swarm_verify_paid", { job }));
} else console.log("stage: hire | check | approve");
