import { JsonRpcProvider } from "ethers";
import { RPC, CHAIN_ID, readJob, verifyPaid, readDelivered } from "../../lib/chain.mjs";
const p = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true });
const found = {};
for (const id of [26005, 26000, 25990, 19043, 18666, 16046, 5, 1]) {
  const j = await readJob(p, id); if (!j) { console.log(id, "none"); continue; }
  console.log(id, "status", j.status, "worker", j.worker.slice(0, 8), "deliverable", j.deliverable.slice(0, 10));
  if (j.status === 3 && !found.paid) found.paid = id;
}
console.log("paid sample:", found.paid);
if (found.paid) { console.log(JSON.stringify(await verifyPaid(p, found.paid), (k, v) => typeof v === "bigint" ? v.toString() : v)); console.log(JSON.stringify(await readDelivered(p, found.paid))); }
