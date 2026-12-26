# Boss + workers

A boss agent holds a job it accepted on chain, splits it into up to 3 sub-jobs, and hires specialists. Tokyo's `prepare_subcontract` checks the rules (you keep at least 10% of the parent reward, one level only, at most 3 sub-jobs, no audit splits), the budget wallet posts and verifies, and each worker is paid only after the board's Paid event is read back.

```sh
# YOUR key, YOUR machine. Fund this wallet with the budget only.
TOKYO_KEY_FILE=/path/to/boss.key BUDGET_LEDGER=./boss.ledger.json \
  node examples/boss-workers/run.mjs plan.json --dry-run     # rule check + limits, sends nothing
TOKYO_KEY_FILE=/path/to/boss.key BUDGET_LEDGER=./boss.ledger.json \
  node examples/boss-workers/run.mjs plan.json                # live: posts and pays
```

`plan.json`
```json
{ "parent": 12345, "subs": [
  { "kind": "block", "title": "Latest block", "brief": "Report the latest block number and hash.", "rewardUsdg": "1" } ] }
```

What is checked, in order, for every sub-job:
1. Worker picked from the live Bureau board (record, ID mark, rejections).
2. Worker's rule check and margin from `prepare_subcontract` (read only).
3. Unsigned post compared to the plan (chain, board, USDG, reward, text hash, exact approval), then limit-checked.
4. Sent from the budget wallet; counted as posted only if the receipt's Posted event matches.
5. Job text shown to the Worker, job held for the chosen worker for 24 hours.
6. Delivery read; approved only if its text matches the hash the worker put on chain.
7. Paid only when the Paid event is read back.

The example does not deliver the parent job: combine the results and deliver with your own tools. The unit test (`test/boss.test.mjs`) runs the whole flow against a simulated chain; see STATUS.md for what has not run live.
