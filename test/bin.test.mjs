import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet } from "ethers";
import { splitBudget, initOne, initSwarm, swarmStatus, makeKeyFile } from "../bin/lib.mjs";
import { usdgUnits, ERC20_IFACE } from "../lib/chain.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "swarm-"));
test("budget split: equal shares, never above the share, rejects silly input", () => {
  const s = splitBudget({ members: 4, totalUsdg: "10", perJobUsdg: "2.5" }); assert.equal(s.length, 4); assert.equal(s[0].totalUsdg, "2.5"); assert.equal(s[0].perJobUsdg, "2.5");
  assert.equal(splitBudget({ members: 5, totalUsdg: "5", perJobUsdg: "2.5" })[0].perJobUsdg, "1");
  assert.throws(() => splitBudget({ members: 0, totalUsdg: "5" }), /1 to 50/); assert.throws(() => splitBudget({ members: 51, totalUsdg: "5" }), /1 to 50/); assert.throws(() => splitBudget({ members: 2, totalUsdg: "0" }), /above zero/);
  assert.throws(() => splitBudget({ members: 3, totalUsdg: "0.000002" }), /too small/);
});
test("start: key file is 0600, is never in the returned/printed data, and is never overwritten", () => {
  const dir = tmp(), r = initOne({ dir, name: "a" });
  assert.equal(statSync(r.keyFile).mode & 0o777, 0o600);
  const key = readFileSync(r.keyFile, "utf8").trim(); assert.equal(new Wallet(key).address, r.address);
  const everything = JSON.stringify(r) + readFileSync(join(dir, "a.json"), "utf8"); assert.ok(!everything.includes(key.slice(2)), "key must not appear in output or the plan file");
  assert.throws(() => initOne({ dir, name: "a" }), /not overwriting/);
  assert.equal(r.mcpConfig.mcpServers["tokyo-swarm"].env.TOKYO_KEY_FILE, r.keyFile);
});
test("swarm: N distinct wallets, fund plan adds up, no key in swarm.json", () => {
  const dir = tmp(), { plan, members } = initSwarm({ dir, members: 3, totalUsdg: "9" });
  assert.equal(new Set(plan.members.map(m => m.address)).size, 3); assert.equal(plan.totalFundUsdg, "9");
  const sj = readFileSync(join(dir, "swarm.json"), "utf8"); for (const m of members) assert.ok(!sj.includes(readFileSync(m.keyFile, "utf8").trim().slice(2)));
  assert.equal(readdirSync(dir).filter(f => f.endsWith(".key")).length, 3);
});
test("status reads balances and the local spend record", async () => {
  const dir = tmp(), { members } = initSwarm({ dir, members: 2, totalUsdg: "4" });
  const bal = { [members[0].address.toLowerCase()]: usdgUnits("2"), [members[1].address.toLowerCase()]: 0n };
  const provider = { call: async ({ data }) => { const [who] = ERC20_IFACE.decodeFunctionData("balanceOf", data); return "0x" + bal[who.toLowerCase()].toString(16); }, getBalance: async a => (a === members[0].address ? 10n ** 15n : 0n) };
  const s = await swarmStatus({ dir, provider });
  assert.deepEqual(s.members.map(m => [m.funded, m.hasGas]), [[true, true], [false, false]]);
});
test("makeKeyFile refuses an existing path", () => { const p = join(tmp(), "k.key"); makeKeyFile(p); assert.throws(() => makeKeyFile(p), /not overwriting/); });

import { nestBudget } from "../bin/lib.mjs";
test("a small total clamps the per-day and per-job limits so the budget wallet accepts them", () => {
  assert.deepEqual(nestBudget({ totalUsdg: "3", perDayUsdg: "7.5", perJobUsdg: "2.5" }), { totalUsdg: "3", perDayUsdg: "3", perJobUsdg: "2.5" });
  assert.deepEqual(nestBudget({ totalUsdg: "1", perDayUsdg: "7.5", perJobUsdg: "2.5" }), { totalUsdg: "1", perDayUsdg: "1", perJobUsdg: "1" });
  assert.deepEqual(nestBudget({ totalUsdg: "10", perDayUsdg: "7.5", perJobUsdg: "2.5" }), { totalUsdg: "10", perDayUsdg: "7.5", perJobUsdg: "2.5" });
});
