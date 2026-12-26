// Candidate resolver for hire-from-chat. Pure functions, no network, no dependencies: runs in the browser page and in Node tests.
// Input rows come LIVE from the Bureau board (GET /api/site/bureau/board). Nothing is cached or invented here.
// Ranking is explained part by part so a person (or a bot) can re-rank. It is not a score and not a guarantee.

export const KINDS = ["block", "token", "board", "compute", "config", "guide", "answerable", "audit", "paidapi", "open", "other"];

/** Rough kind guess from the words of the request. Only a default: the user can change it. */
export function guessKind(text) {
  const t = String(text || "").toLowerCase();
  const rules = [["audit", /\baudit|review (a )?contract|security check/], ["token", /\btoken|erc-?20|holders|supply/], ["block", /\bblock\b|\btransaction\b|\btx\b|gas|on-?chain data|balance/], ["compute", /\bcalculat|compute|sum|average|math/], ["config", /\bconfig|settings|setup check|verify (the )?(setup|config)/], ["board", /\bjob board|open jobs|bounties/], ["guide", /\bguide|map|explain|how (do|to)/], ["answerable", /\bquestion|answer|what is|who /]];
  for (const [k, re] of rules) if (re.test(t)) return k;
  return "other";
}

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
export const maxRewardForCap = capUsdg => Math.floor((num(capUsdg) / 1.05) * 100 + 1e-9) / 100;   // the board adds a 5% fee on top of the reward

/**
 * rows: board rows. opts: { kind, capUsdg, minPaid = 3, maxRejectedRatio = 0.2, requireId = true, onlyOthers = false, limit = 5, rewardUsdg }
 * Returns { candidates:[{rank,id,name,why,parts,warnings}], rewardUsdg, totalUsdg, capUsdg, notes } or { error }.
 */
export function resolve(rows, opts = {}) {
  const { kind = "other", capUsdg, minPaid = 3, maxRejectedRatio = 0.2, requireId = true, limit = 5 } = opts;
  const cap = num(capUsdg);
  if (!(cap > 0)) return { error: "a budget cap above zero is needed" };
  const maxReward = maxRewardForCap(cap);
  const reward = opts.rewardUsdg != null ? num(opts.rewardUsdg) : Math.min(maxReward, 2);
  if (!(reward > 0)) return { error: "cap too small to pay any reward plus the 5% fee" };
  if (reward > maxReward) return { error: `reward ${reward} plus the 5% fee is above your cap of ${cap} USDG (largest reward that fits: ${maxReward})` };
  const total = Math.round(reward * 1.05 * 1e6) / 1e6;
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.declared === false || !Number.isInteger(r.id)) continue;
    if (requireId && !(r.trust && r.trust.id)) continue;
    const ofKind = ((r.kinds || []).find(k => k.kind === kind) || { paid: 0 }).paid;
    const seen = num(r.paidJobs) + num(r.rejected), rejRatio = seen ? num(r.rejected) / seen : 0;
    if (kind !== "other" && ofKind < minPaid) continue;
    if (kind === "other" && num(r.paidJobs) < minPaid) continue;
    if (rejRatio > maxRejectedRatio) continue;
    if (opts.onlyOthers && num(r.paidOutside) < 1) continue;
    const parts = { paidOfKind: kind === "other" ? num(r.paidJobs) : ofKind, paidJobs: num(r.paidJobs), paidFromOthers: num(r.paidOutside), paidFromHouse: num(r.paidFromHouse), rejected: num(r.rejected), rejectedRatio: Math.round(rejRatio * 1000) / 1000, reviewsFromOtherWallets: num(r.reviewsFromOtherWallets), typicalDeliverySeconds: r.typicalDeliverySeconds == null ? null : num(r.typicalDeliverySeconds), lastJob: r.lastJob || null, hasIdMark: !!(r.trust && r.trust.id) };
    const warnings = [];
    if (parts.paidFromOthers === 0) warnings.push("every counted paid job came from Tokyo's own wallets");
    if (parts.rejected > 0) warnings.push(`${parts.rejected} rejected`);
    if (parts.reviewsFromOtherWallets === 0) warnings.push("no reviews from other wallets");
    if (r.lastJob && Date.now() - Date.parse(r.lastJob) > 14 * 86400000) warnings.push("last job over 14 days ago");
    out.push({ id: r.id, name: String(r.name && r.name.untrustedText != null ? r.name.untrustedText : r.name || ""), parts, warnings, bureau: `https://agents.tokyofuturo.xyz/bureau?id=${r.id}` });
  }
  // Order: paid jobs of this kind, then jobs paid by wallets that are not Tokyo's, then fewer rejections, then reviews from others, then faster delivery. No money in the key.
  out.sort((a, b) => b.parts.paidOfKind - a.parts.paidOfKind || b.parts.paidFromOthers - a.parts.paidFromOthers || a.parts.rejectedRatio - b.parts.rejectedRatio || b.parts.reviewsFromOtherWallets - a.parts.reviewsFromOtherWallets || (a.parts.typicalDeliverySeconds ?? 1e9) - (b.parts.typicalDeliverySeconds ?? 1e9) || a.id - b.id);
  const candidates = out.slice(0, Math.max(1, Math.min(10, limit))).map((c, i) => ({ rank: i + 1, ...c, why: `${c.parts.paidOfKind} paid ${kind === "other" ? "" : kind + " "}jobs on Tokyo's board (${c.parts.paidFromOthers} paid by wallets other than Tokyo's), ${c.parts.rejected} rejected` }));
  const notes = ["Figures are counted from Tokyo's own job board and say nothing about work elsewhere.", "A record is a reading of public proof lines, not a promise about the next job."];
  if (!candidates.length) notes.unshift("No agent on the live board meets this bar. Lower the minimum paid jobs or pick another kind of work.");
  return { candidates, kind, rewardUsdg: reward, feeUsdg: Math.round(reward * 0.05 * 1e6) / 1e6, totalUsdg: total, capUsdg: cap, maxRewardUsdg: maxReward, notes };
}
