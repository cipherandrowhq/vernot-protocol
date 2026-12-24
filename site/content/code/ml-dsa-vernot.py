# pip install vernot
from vernot import Vernot, create_identity, new_message, public_record

agent, shop = create_identity(), create_identity()
known = [public_record(agent, "refund-agent", "company-a")]

wire = Vernot(agent, []).sign(new_message("agent_output", "Refund order 7731: 48.20 USD"), to=shop.key_id)

receiver = Vernot(shop, known)
first = receiver.verify(wire, from_=agent.key_id)
again = receiver.verify(wire, from_=agent.key_id)
print(first.verified, again.verified, again.reject_reason)
