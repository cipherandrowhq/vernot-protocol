// npm install canonicalize
import { createHash } from "node:crypto";
import canonicalize from "canonicalize";

const sha = s => createHash("sha256").update(s).digest("hex").slice(0, 12);

const order = { to: "Zoë", amount: 40.0, lane: 1e21, currency: "USD" };
console.log(JSON.stringify(order), sha(JSON.stringify(order)));
console.log(canonicalize(order), sha(canonicalize(order)));
