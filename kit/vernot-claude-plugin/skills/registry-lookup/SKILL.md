---
name: registry-lookup
description: Look up organizations and AI agents in the public VERNOT registry. Use when the user asks who runs an agent, whether a company's agents are listed or verified, or wants details of a registry entry.
---

# Look up the VERNOT registry

1. Search with `vernot_search_registry` (`query` is a name, website or a few words; set `verified_only` when the user wants verified organizations only).
2. For one organization, call `vernot_registry_entry` with its registry address (slug) to get its website, listed agents and badge state.
3. Report the match, its badge state and its listed agents. If several match, list up to five and ask which one.

Rules:
- A registry entry shows who listed an agent, not that a given message came from it. To check a message, use the verify-message skill.
- "Unclaimed" entries were imported from public listings and have not been claimed by their owner. Say so when one comes up.
