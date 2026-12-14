// A three-agent handoff across two companies: planner -> approver -> executor.
// The executor acts only when it can check both signatures and that the approval answers
// the plan it was shown. Run from the repo root: npm ci && npm run example:handoff
import { createIdentity, publicRecord, newMessage, vernot } from "../src/vernot/sdk";

const planner = await createIdentity();   // acme's buying agent
const approver = await createIdentity();  // acme's approval agent
const executor = await createIdentity();  // globex's order agent
const peers = [
  publicRecord(planner, "planner", "acme"),
  publicRecord(approver, "approver", "acme"),
  publicRecord(executor, "executor", "globex"),
];
const P = vernot({ identity: planner, peers });
const A = vernot({ identity: approver, peers });
const X = vernot({ identity: executor, peers });

// 1. The planner asks the approver to sign off on an order.
const plan = newMessage("approval_request", "Order 40 units of SKU 1182 at $12.50", { metadata: { total_usd: 500 } });
const planEnv = await P.sign(plan, approver.keyId);
const seenPlan = await A.verify(planEnv, { from: planner.keyId });
console.log(`approver checked the plan: ${seenPlan.verified}`);

// 2. The approver answers and names the plan it approved. The reply goes to the executor.
const approval = newMessage("approval_granted", "Approved", { metadata: { in_reply_to: plan.id, total_usd: 500 } });
const approvalEnv = await A.sign(approval, executor.keyId);

// 3. The planner's own signed order also goes to the executor.
const orderEnv = await P.sign(newMessage("task_request", "Order 40 units of SKU 1182 at $12.50", { id: plan.id, metadata: { total_usd: 500 } }), executor.keyId);

// 4. The executor verifies both, then checks that they belong together.
const order = await X.verify(orderEnv, { from: planner.keyId });
const okd = await X.verify(approvalEnv, { from: approver.keyId });
const linked = okd.msg.metadata.in_reply_to === order.msg.id;
console.log(`executor: order ${order.verified}, approval ${okd.verified}, approval answers this order: ${linked}`);

// 5. The planner tries to skip the approver and passes off a plan it signed itself as the approval.
const fakeApproval = await P.sign(newMessage("approval_granted", "Approved", { metadata: { in_reply_to: plan.id } }), executor.keyId);
const forged = await vernot({ identity: executor, peers }).verify(fakeApproval, { from: approver.keyId });
const fromApprover = forged.verified && forged.keyId === approver.keyId;
console.log(`forged approval: really from the approver? ${fromApprover} (it was signed by ${forged.agentId ?? "someone else"})`);

// 6. A message meant for the approver is refused by the executor: it is signed for someone else.
const wrongRecipient = await vernot({ identity: executor, peers }).verify(planEnv, { from: planner.keyId });
console.log(`plan replayed to the executor: ${wrongRecipient.verified} (${wrongRecipient.rejectReason})`);

if (!(order.verified && okd.verified && linked) || fromApprover || wrongRecipient.verified) process.exit(1);
