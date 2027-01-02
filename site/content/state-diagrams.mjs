// The state diagrams on /security.html#state-diagrams. Same states and arrow ids as
// docs/vernot/security/STATE-MACHINES.md, which a test walks against the code; state-diagrams.nodetest.mjs
// fails when an arrow there is missing here.
const H = 46;
const box = (x, y, w, lines, end) => `<rect class="${end ? "end" : "st"}" x="${x}" y="${y}" width="${w}" height="${H}" rx="6"/>`
  + [].concat(lines).map((t, i, a) => `<text x="${x + w / 2}" y="${y + H / 2 + 5 + (i - (a.length - 1) / 2) * 17}">${t}</text>`).join("");
const line = (d, mark, cls = "") => `<path class="ln ${cls}" d="${d}" marker-end="url(#${mark})"/>`;
const tag = (x, y, t) => { const w = t.length * 8 + 12; return `<rect class="tg" x="${x - w / 2}" y="${y - 12}" width="${w}" height="24" rx="12"/><text class="tt" x="${x}" y="${y + 4.5}">${t}</text>`; };
const dot = (x, y) => `<circle class="dt" cx="${x}" cy="${y}" r="6"/>`;
const group = (x, y, w, h) => `<rect class="gr" x="${x}" y="${y}" width="${w}" height="${h}" rx="10"/>`;

const figure = (id, label, height, draw, arrows) => {
  const m = `sd-${id}`;
  return `<figure class="sd"><svg viewBox="0 0 420 ${height}" role="img" aria-label="${label}"><defs><marker id="${m}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 10 5 0 10z"/></marker></defs>${draw(m)}</svg>
<dl>${arrows.map(([k, t]) => `<div><dt>${k}</dt><dd>${t}</dd></div>`).join("")}</dl></figure>`;
};
const c = (s) => `<code>${s}</code>`;

const replay = figure("replay", "Replay protection. A message is unseen, then seen once it is accepted, then forgotten after its time has passed.", 330, (m) =>
  line("M170 56V140", m) + line("M170 190V272", m)
  + line("M240 20C300 8 300 60 240 46", m) + line("M240 152C300 140 300 192 240 178", m) + line("M240 284C300 272 300 324 240 310", m)
  + line("M100 165C30 150 30 48 98 34", m, "ds")
  + box(100, 10, 140, "Unseen") + box(100, 142, 140, "Seen") + box(100, 274, 140, "Forgotten")
  + tag(170, 98, "R1") + tag(310, 33, "R2 to R5") + tag(286, 165, "R6") + tag(170, 230, "R7") + tag(286, 297, "R8") + tag(47, 99, "R9"), [
  ["R1", "Signed in the last 5 minutes and not seen before: accepted, and remembered in the same step."],
  ["R2", `Too old, or the receiver's clock went backwards: ${c("stale")}.`],
  ["R3", `Signed more than 30 seconds in the future: ${c("future")}.`],
  ["R4", `The list of seen messages can't be reached: ${c("unavailable")}. The sender may retry.`],
  ["R5", `The sender already has a million messages on the list: ${c("replay")}. Nothing is dropped to make room.`],
  ["R6", `The same message again: ${c("replay")}, or ${c("stale")} after 5 minutes.`],
  ["R7", "24 hours after it was signed, plus a margin, the entry is dropped."],
  ["R8", `The same message after that: ${c("stale")}.`],
  ["R9", `A restart empties a list kept only in memory, so a message can pass again while it is fresh. Keep the list in a store that survives.`],
]);

const grants = figure("grants", "Delegation grants. A grant waits for its start, is in force, and then expires, is revoked, or ends with its issuer's key.", 334, (m) =>
  group(8, 40, 236, 204)
  + line("M105 14V62", m) + line("M99 12C22 18 18 60 20 120S22 198 38 199", m) + line("M105 110V174", m) + line("M105 222V284", m)
  + line("M170 186C208 176 208 224 170 212", m) + line("M244 95H310", m) + line("M244 193H310", m)
  + dot(105, 12) + box(40, 64, 130, "Waiting") + box(40, 176, 130, "In force") + box(40, 286, 130, "Expired", 1)
  + box(312, 72, 104, "Revoked", 1) + box(312, 170, 104, ["Issuer's key", "ended"], 1)
  + tag(105, 34, "G1") + tag(22, 130, "G2") + tag(105, 142, "G3") + tag(212, 187, "G4") + tag(212, 213, "G5") + tag(105, 258, "G6") + tag(275, 95, "G7") + tag(275, 193, "G8"), [
  ["G1", `Signed for a later start: ${c("delegation_expired")} until then.`],
  ["G2", "Signed to start now, for 7 days at most."],
  ["G3", "Its start time comes."],
  ["G4", "A request inside every limit: allowed."],
  ["G5", "A request past any limit: refused, and it uses up nothing."],
  ["G6", `Its end time comes: ${c("delegation_expired")}.`],
  ["G7", `Its issuer revokes it: ${c("delegation_revoked")}, at receivers that check grant status.`],
  ["G8", `The key that signed it is revoked or expires: ${c("delegation_untrusted")}.`],
]);

const keys = figure("keys", "Signing keys. A key is active, then ending once a newer key takes over, then expired. It can be revoked from any of these, and a revoked key never comes back.", 334, (m) =>
  group(8, 40, 200, 204)
  + line("M105 14V62", m) + line("M105 110V174", m) + line("M105 244V284", m) + line("M208 153H298", m)
  + line("M170 309H330Q356 309 356 283V178", m) + line("M336 130C324 76 388 76 376 128", m)
  + dot(105, 12) + box(40, 64, 130, "Active") + box(40, 176, 130, "Ending") + box(40, 286, 130, "Expired") + box(300, 130, 112, "Revoked", 1)
  + tag(105, 34, "K1") + tag(105, 142, "K2") + tag(105, 258, "K3") + tag(252, 153, "K4") + tag(356, 240, "K4") + tag(356, 88, "K5"), [
  ["K1", "Registered once, for 180 days at most."],
  ["K2", "The owner rotates to a newer key. Both work until the old one ends, 7 days later at most."],
  ["K3", `Its end date comes: ${c("key_expired")}.`],
  ["K4", `The owner revokes it: ${c("key_revoked")}. Receivers see it within 5 minutes.`],
  ["K5", "The owner finds it was stolen earlier and moves that date back. It can never move forward."],
]);

export const stateDiagrams = `<h2 id="state-diagrams">State diagrams</h2>
<p>For reviewers: how the parts that remember something, or depend on time, change. Nothing enters a diagram before its signature is checked. What each arrow means, and the limits, are in <a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/docs/vernot/security/STATE-MACHINES.md">the full document</a>.</p>
<h3 id="state-replay">Replay protection</h3>
${replay}
<h3 id="state-grants">Delegation grants</h3>
${grants}
<p>A grant passed on to another agent can only get <a href="/delegation.html">narrower</a>: fewer actions, a shorter time, and every limit of the grants above it still applies.</p>
<h3 id="state-keys">Key rotation</h3>
${keys}
<p>An old message signed before a key expired or was compromised still checks, if a receipt fixes when it was made.</p>`;
