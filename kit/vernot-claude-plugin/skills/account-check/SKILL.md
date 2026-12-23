---
name: account-check
description: Review a VERNOT Cloud account. Use when the user asks about their VERNOT receipt usage, plan, monthly cap or charges, their receipts and fleets, the receipt links they shared with partners, or recent sign ins, key changes and other account activity.
---

# Review a VERNOT Cloud account

The VERNOT connector reads the account the user approved when they connected it. It can only read.

1. Pick the tools the question needs:
   - Usage, plan, cap, what is left, charge so far: `vernot_account_usage` (pass `month` as YYYY-MM for another month).
   - Receipt links shared with partners, expiry and acknowledgements: `vernot_list_receipt_links`.
   - One receipt and its proof: `vernot_get_receipt` (pass `ref`, such as "17" or "s2/17").
   - Which receipt logs hold the account's receipts: `vernot_receipt_shards`.
   - Fleets (groups of API keys), their limits and waiting requests: `vernot_list_fleets`.
   - Who did what and when: `vernot_recent_activity` (`limit` up to 100).
2. Lead with the answer in one or two sentences, then the numbers.
3. When asked for a health check, call usage, receipt links, fleets and recent activity, and flag only what needs attention:
   - usage above 80% of the cap,
   - receipt links that expire within 7 days,
   - sign ins, new API keys, removed people or plan changes the user may not expect.

Rules:
- The connector cannot stamp, make or revoke keys, invite people, change limits or billing. For those, point the user to their dashboard at https://dash.vernot.dev/account/.
- Never ask for or repeat an API key.
- If a tool says the app was disconnected or the token expired, tell the user to reconnect VERNOT in Claude's connector settings.
