# pip install vernot
from vernot import StaticKeyResolver, action_target, create_identity, public_record, sign_approval, verify_approval

agent, dana = create_identity(), create_identity()       # in real use Dana's key stays on Dana's device
people = StaticKeyResolver([public_record(dana, "dana", "company-a")])

TOOL = "mcp:tool:pay_invoice"
held = {"invoice": "INV-204", "to": "acct_9", "amount": "1200.00"}

# Dana sees these exact arguments and signs a yes that lasts five minutes.
yes = sign_approval(dana, agent=agent.key_id, action=TOOL, target=action_target(TOOL, held), ttl_ms=5 * 60_000)

def allowed(args):
    want = {"agent": agent.key_id, "action": TOOL, "target": action_target(TOOL, args), "decision": "approved"}
    return verify_approval(yes, people, [dana.key_id], expect=want)

print(allowed(held)["ok"])
print(allowed({**held, "amount": "9200.00"}))
