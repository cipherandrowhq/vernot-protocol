// What 0.5.0 added, for llms.txt on both sites. Shown once SITE.sdkPublished reaches 0.5.0 (Python only items wait for SITE.pyPublished).
import { atLeast } from "./release-040.mjs";
export const RELEASE_050 = [
  ["Revoke a delegation grant", "The issuer signs a revocation; VERNOT Cloud answers signed status lookups, and a receiver refuses a revoked grant. Open and never charged."],
  ["Use limits on grants", "`once` and `budget` caveats, judged against a receiver ledger, so a refused call spends nothing."],
  ["Signed acceptance", "Sign that you accepted or rejected the exact wire you received, and check it later."],
  ["Run your own key registry", "Self-hosted keys, rotation, revocation and the revocation feed, with a `vernot registry` command."],
  ["Per agent gateway tokens", "Give each agent its own token in the open gateway."],
  ["create-vernot-app --cloud", "Sign in to VERNOT Cloud from the terminal or from an agent and save the API key outside the project."],
  ["Twilio approvals", "Python and TypeScript: approve a held voice agent call with a passkey or a one time code.", "py"],
];
export const release050 = site => RELEASE_050.filter(([, , only]) => atLeast(only === "py" ? (site.pyPublished ?? site.sdkPublished) : site.sdkPublished, "0.5.0"));
