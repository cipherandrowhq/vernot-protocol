// Machine-readable discovery files for agents: the Agent Skills index, the homepage Link header
// and the web app manifest. Only things that exist are listed: vernot.dev has no sign-in, no
// remote MCP server and no A2A agent, so there is no OAuth metadata, MCP server card or agent card.
import { createHash } from "node:crypto";
import { SITE } from "./site.mjs";
import { agentPrompt } from "./agent-setup.mjs";

const SKILLS_SCHEMA = "https://schemas.agentskills.io/discovery/0.2.0/schema.json";

// Agent Skills Discovery v0.2.0 (github.com/cloudflare/agent-skills-discovery-rfc): one SKILL.md per skill.
export function agentSkills({ site = SITE.url, launch = SITE.launch } = {}) {
  const list = [{
    name: "vernot-setup",
    description: "Set up VERNOT in a project: install the SDK, sign an AI agent message with ML-DSA-44 (NIST FIPS 204), verify it, and see a tampered copy and a replay refused. Use when asked to sign or verify agent messages with VERNOT.",
    body: `# Set up VERNOT\n\nFollow these steps in the user's project. Signing and verifying run locally: no account, no API key.\n\n${agentPrompt("other", { site, launch })}\n\nMore for agents: ${site}/llms.txt and ${site}/agent-setup.md.\n`,
  }];
  const files = list.map(s => ({ path: `.well-known/agent-skills/${s.name}/SKILL.md`, body: `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n\n${s.body}` }));
  const index = {
    $schema: SKILLS_SCHEMA,
    skills: list.map((s, i) => ({
      name: s.name, type: "skill-md", description: s.description, url: `/${files[i].path}`,
      digest: "sha256:" + createHash("sha256").update(files[i].body).digest("hex"),
    })),
  };
  return { index, files };
}

// RFC 8288 Link header for the homepage, with relations agents look for (RFC 9727 api-catalog, RFC 8631).
// api-catalog only once the Cloud API is live (the catalog is not published before then).
export const homeLinks = ({ apiLive = false } = {}) => [
  ...(apiLive ? [`</.well-known/api-catalog>; rel="api-catalog"`] : []),
  `</openapi.json>; rel="service-desc"; type="application/openapi+json"`,
  `</spec.html>; rel="service-doc"; type="text/html"`,
  `</llms.txt>; rel="describedby"; type="text/plain"`,
  `</index.md>; rel="alternate"; type="text/markdown"`,
].join(", ");

export const webManifest = () => ({
  name: "VERNOT", short_name: "VERNOT", start_url: "/", display: "browser",
  background_color: "#0d0d0c", theme_color: "#0d0d0c",
  icons: [
    { src: "/assets/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/assets/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/assets/vernot-favicon.svg", sizes: "any", type: "image/svg+xml" },
  ],
});
