// The poster's review queue: what is waiting on YOU, and when the 72 hour window ends (after which the worker can claim the pay by silence).
// Read only. Shared by the swarm_review_queue tool and the `review` command. Every fact comes from the chain; the delivered text comes from the Worker and is checked against the chain's hash.
import { readJob, STATUS_NAMES, REVIEW_WINDOW_S, deliveryMatches } from "./chain.mjs";

/** entries = ledger post entries (confirmed, not settled, not rejected). deliveredText(job) -> string|null (null = could not ask). */
export async function reviewQueue({ provider, entries, deliveredText, now = Math.floor(Date.now() / 1000), who = null }) {
  const queue = [];
  for (const e of entries.filter(x => x.kind === "post" && x.state === "confirmed" && x.job != null && !x.settled)) {
    const j = await readJob(provider, e.job); if (!j) continue;
    const row = { ...(who ? { wallet: who } : {}), job: Number(e.job), status: STATUS_NAMES[j.status] || String(j.status) };
    if (j.status === 3) { row.action = "none"; row.note = "paid"; queue.push(row); continue; }
    if (j.status === 6 || j.status === 4 || j.status === 5) { row.action = "none"; row.note = "closed"; queue.push(row); continue; }
    if (j.status === 8) { row.action = "wait"; row.note = "escalated to a ruling"; queue.push(row); continue; }
    if (j.status === 7) { row.action = "none"; row.note = "rejected; the worker has 48 hours to escalate, then it can be settled"; queue.push(row); continue; }
    if (j.status !== 2) { row.action = "wait"; queue.push(row); continue; }
    const end = j.deliveredAt + REVIEW_WINDOW_S;
    Object.assign(row, { worker: j.worker, rejectBeforeUtc: new Date(end * 1000).toISOString(), hoursLeft: Math.round((end - now) / 360) / 10 });
    const text = await deliveredText(e.job);
    // Three different situations, three different weights of evidence:
    //   match      the text hashes to what the worker put on chain: read it, then approve or reject on the merits
    //   mismatch   text exists but is NOT what the worker hashed: strong sign of a bad or altered delivery
    //   none       no text on the Worker at all: the work cannot be checked. Missing is not proof of bad work (the worker may simply not have sent it)
    row.textState = text == null ? "unknown" : text.length === 0 ? "none" : deliveryMatches(j.deliverable, text) ? "match" : "mismatch";
    row.textReadable = row.textState === "match" || row.textState === "mismatch"; row.textMatchesChain = row.textState === "match";
    row.action = end <= now ? "window_closed" : row.textState === "match" ? "read_then_approve_or_reject" : row.textState === "mismatch" ? "reject_text_does_not_match_chain" : "reject_unless_text_appears";
    row.why = row.textState === "none" ? "No text was sent to the Worker, so the work cannot be checked. That is missing evidence, not proof the work was bad; the rejection reason should say exactly that." : row.textState === "mismatch" ? "Text exists but does not hash to what the worker delivered on chain." : row.textState === "unknown" ? "Could not ask the Worker for the text." : undefined;
    if (!row.why) delete row.why;
    row.urgent = end > now && end - now < 24 * 3600;
    queue.push(row);
  }
  return queue;
}
