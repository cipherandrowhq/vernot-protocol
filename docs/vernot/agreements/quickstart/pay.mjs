// Pays an agreement that is okay to pay, from your own Stripe account, then signs that you did. VERNOT never sees your
// Stripe key or the payment. If this stops after the payment went out and more than 30 days pass, look in Stripe before
// you run it again. Needs Stripe Global Payouts, and the other company set up there as a recipient.
export async function pay(ours, id, { from, recipient, send = fetch }) {
  const { payment } = await ours.read(id);
  if (payment?.status !== "okay") return payment; // "sent" means you already paid
  const [amount, currency] = payment.amount.split(" ");
  if (!/^\d+\.\d\d USD$/.test(payment.amount)) throw new Error(`Pay ${payment.amount} by hand: this example only does dollars`);
  const money = { value: Number(amount.replace(".", "")), currency: currency.toLowerCase() };
  const answer = await send("https://api.stripe.com/v2/money_management/outbound_payments", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, "Content-Type": "application/json", "Stripe-Version": "2026-12-16.endive",
      "Idempotency-Key": payment.idempotencyKey, // a repeat within 30 days doesn't pay twice
    },
    body: JSON.stringify({ from: { financial_account: from, currency: money.currency }, to: { recipient, currency: money.currency }, amount: money, metadata: { vernot_agreement: id } }),
  });
  const sent = await answer.json();
  if (!answer.ok) throw new Error(`Stripe said ${answer.status}: ${sent.error?.message}. Nothing was signed; run it again.`);
  // This says you sent it. A payout can still fail or come back, so the other company says when the money arrived.
  return (await ours.move(id, "paid", { text: sent.id })).payment;
}
