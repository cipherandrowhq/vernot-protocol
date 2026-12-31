// The addresses a build can change, and what they are on the live sites. Staging builds both sites with its own.
// Translations are made from the live English, so fingerprints are taken with the live addresses put back, and a
// translation gets this build's address wherever the English beside it has one. A live build changes nothing.
const LIVE = {
  PORTAL_URL: "https://dash.vernot.dev/account",
  CLOUD_URL: "https://cipherandrow.com",
  PROTOCOL_URL: "https://vernot.dev",
  API_URL: "https://api.vernot.dev",
};
export const address = name => (process.env[name] || LIVE[name]).replace(/\/$/, "");

// [live, this build's], longest first: staging's dashboard is a folder of its vernot.dev pages.
const changed = Object.keys(LIVE).map(n => [LIVE[n], address(n)]).filter(([live, here]) => live !== here).sort((a, b) => b[1].length - a[1].length);
const bare = u => u.replace("https://", "");
// Addresses first, then host names written out as link text ("vernot.dev").
// The staging Cloud site answers its API at its own address, so there an address is the API's when an API path follows
// it or when it is a data-api value (the quote is escaped inside JSON).
const API = address("API_URL"), shared = API !== LIVE.API_URL && ["CLOUD_URL", "PROTOCOL_URL"].some(n => address(n) === API);
const apiBack = s => (shared ? s.replaceAll(`${API}/api/`, `${LIVE.API_URL}/api/`).replace(/(data-api=\\?")([^"\\]*)/g, (m, a, u) => (u === API ? a + LIVE.API_URL : m)) : s);
export const liveText = s => [...changed, ...changed.map(c => c.map(bare))].reduce((t, [live, here]) => t.replaceAll(here, live), apiBack(s));

export function hereText(translation, english) {
  if (!changed.length) return translation;
  const en = JSON.stringify(english);
  return JSON.parse(JSON.stringify(translation).replace(/https:\/\/[\w./?#=%~+-]*[\w/]/g, u => {
    for (const [live, here] of changed) if (u.startsWith(live) && en.includes(here + u.slice(live.length))) return here + u.slice(live.length);
    return u;
  }));
}
