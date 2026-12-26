import { JsonRpcProvider, Interface } from "ethers";
import { RPC, CHAIN_ID, readJob, USDG, same } from "../../lib/chain.mjs";
const p = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true });
for (const id of [26003, 26002, 26001, 26004, 25999, 25998, 25995, 25980, 25970, 25960, 19043, 19044, 19042, 19826]) {
  const j = await readJob(p, id); if (j && j.status === 3 && same(j.token, USDG)) { console.log("USDG paid job:", id); break; }
}
