# VERNOT Cloud for Claude

VERNOT Cloud is how companies trust each other's AI agents. You delegate to an agent and sign its limits, a gateway you run enforces your rules, holds what needs a person's approval and has a kill switch, and both sides get a signed receipt. Messages are signed with quantum safe keys (ML-DSA-44, NIST FIPS 204), so the receiver can check which agent sent a message and that nothing in it changed.

This plugin brings VERNOT into Claude: a read only connector to VERNOT Cloud and four skills that tell Claude how to use it.

## What you get

| Skill | Use it to |
| --- | --- |
| `verify-message` | Check a signed agent message or an agent key id: valid or not, who signed it, whether the key is still active. |
| `account-check` | See your agents, held calls and limits, and read your VERNOT Cloud usage, plan and charges, your receipts and fleets, the receipt links you shared, and recent account activity. |
| `registry-lookup` | Find organizations and agents in the public VERNOT registry and their badge state. |
| `add-signing` | Add VERNOT signing and verifying to your own TypeScript or Python agent code (Claude Code). |

The connector, `vernot`, is the hosted MCP server at `https://api.vernot.dev/mcp`. It has fourteen tools and every one is read only:

| Tool | Reads |
| --- | --- |
| `vernot_list_agents` | Your agents: which are active or stopped, their last receipt and this month's calls |
| `vernot_held_calls` | Calls your gateway held for a person, and where to decide |
| `vernot_why_blocked` | Why a call was held or blocked, in plain words |
| `vernot_limits` | Receipts used against your limit, charges so far, and each gateway's guard and firewall |
| `vernot_verify_message` | Checks a signed message against the VERNOT key registry |
| `vernot_lookup_agent_key` | One agent key's public record |
| `vernot_search_registry` | The public registry, by name or website |
| `vernot_registry_entry` | One organization's public registry entry |
| `vernot_account_usage` | Your account's receipts, plan, cap and charge so far |
| `vernot_list_receipt_links` | Receipt links you shared, without their keys |
| `vernot_get_receipt` | One receipt, with the proof that it is in the log |
| `vernot_receipt_shards` | Which receipt logs hold your receipts |
| `vernot_list_fleets` | Your fleets: groups of API keys, their limits and waiting requests |
| `vernot_recent_activity` | Your account's audit log |

## Use it

1. Install the plugin. In Claude Code: `/plugin marketplace add cipherandrowhq/vernot-protocol`, then `/plugin install vernot@vernot-protocol`.
2. Connect VERNOT. Claude opens a VERNOT Cloud sign in. Pick your team and approve read only access. Owners and admins can approve; a free account works.
3. Ask, for example: "Show my agents", "What needs my approval?", "How many receipts have we used this month?", "Is this signed message genuine?", "Who signed in to our VERNOT account this week?", "Is Northwind Agents in the VERNOT registry?"

To disconnect, open your VERNOT Cloud dashboard, go to API keys, then Connected apps, and choose Disconnect. Claude loses access at once.

Full guide: https://vernot.dev/claude.html

## What it cannot do

The connector cannot stamp messages, stop or start agents, sign or revoke grants, approve held actions, make or revoke API keys, invite people, or change limits, settings or billing. It never sees your API keys or secret signing keys. Do those in your dashboard at https://dash.vernot.dev/account/.

## Data

- The connector sends your tool inputs (a message's wire bytes, a key id, a search term, a month) to `api.vernot.dev`, run by Cipher & Row, and returns what VERNOT Cloud answers. Message checks do not keep the message.
- Sign in uses OAuth 2.0 with PKCE. VERNOT Cloud keeps the app's name, who approved it and when, and one way hashes of its tokens. Access tokens last one hour.
- The `add-signing` skill asks before it installs `@vernotprotocol/sdk` from npm or `vernot` from PyPI into your project. Signing then runs on your machine and sends nothing to us unless you choose to stamp.
- The plugin runs no scripts or hooks of its own.

Privacy policy: https://cipherandrow.com/legal

## Support

support@vernot.dev, or open an issue at https://github.com/cipherandrowhq/vernot-protocol/issues.

## License

Apache License 2.0. See LICENSE and NOTICE. VERNOT is a trademark of CIPHERANDROW LLC.
