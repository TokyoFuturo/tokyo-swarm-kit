import { makeHandler } from "../../hosted/worker.mjs";
import { Wallet } from "ethers";
const h = makeHandler(); const w = Wallet.createRandom().address;
const call = async (p, b) => (await (await h(new Request("https://x.test" + p, { method: "POST", body: JSON.stringify(b) }))).json());
const f = await call("/api/find_agents", { kind: "block", cap_usdg: 3 }); console.log("find", f.candidates.length, f.candidates[0] && f.candidates[0].id);
const q = await call("/api/quote_hire", { agent_id: f.candidates[0].id, wallet: w, title: "Live smoke", detail: "Read the latest block and report it.", brief: "One line.", reward_usdg: 2 }); console.log("quote", q.ok, q.totalUsdg, q.calls && q.calls.length, q.error);
console.log("verify_paid job 1", JSON.stringify(await call("/api/verify_paid", { job: 1 })));
console.log("check_text", JSON.stringify(await call("/api/check_text", { job: 99999999, text: "x" })));
