(* VERNOT-BQE suite 0x02 (docs/spec/VERNOT-SPEC.md, Section 9), symbolic model.
   Primitives are ideal: KEMs, AEAD, ML-DSA (EUF-CMA), hashes.
   LEAK selects which X-Wing half the attacker is given: none, x25519, mlkem. *)

free c: channel.

type skey. type pkey. type kemsk. type kempk. type key.

fun pk(skey): pkey.
fun sign(bitstring, skey, bitstring): bitstring.
reduc forall m: bitstring, k: skey, ctx: bitstring;
  checksign(sign(m, k, ctx), m, pk(k), ctx) = true.

fun kemPub(kemsk): kempk.
fun kemct(kempk, key): bitstring.
reduc forall s: kemsk, ss: key; decaps(s, kemct(kemPub(s), ss)) = ss.

fun comb(key, key, bitstring, bitstring): key.   (* X-Wing combiner *)
fun kdf(key): key.
fun kid(pkey): bitstring.

fun aenc(key, bitstring, bitstring, bitstring): bitstring.
reduc forall k: key, n: bitstring, a: bitstring, m: bitstring;
  adec(k, n, a, aenc(k, n, a, m)) = m.

const suite1: bitstring. const suite2: bitstring.
const ctxV2: bitstring. const ctxNone: bitstring.

free secretMsg: bitstring [private].
table seen(pkey, bitstring).

event Sent(pkey, bitstring, bitstring, bitstring).
event Recv(pkey, bitstring, bitstring, bitstring).
event AcceptLegacy(pkey, bitstring).

query attacker(secretMsg).
(* Authenticity: every accepted (sender, nonce, sent_at, message) was sent as such. *)
query p: pkey, n: bitstring, t: bitstring, m: bitstring; event(Recv(p, n, t, m)) ==> event(Sent(p, n, t, m)).
(* Replay: stated injectively. ProVerif's table abstraction cannot express the
   atomic seen-set check, so this is expected to be reported false; see README. *)
query p: pkey, n: bitstring, t: bitstring, m: bitstring; inj-event(Recv(p, n, t, m)) ==> inj-event(Sent(p, n, t, m)).
query p: pkey, m: bitstring; event(AcceptLegacy(p, m)).

let Sender(skS: skey, pkRm: kempk, pkRx: kempk, m: bitstring) =
  new nonce: bitstring; new ts: bitstring; new ssM: key; new ssX: key; new n: bitstring;
  let ctM = kemct(pkRm, ssM) in
  let ctX = kemct(pkRx, ssX) in
  let k = kdf(comb(ssM, ssX, ctM, ctX)) in
  let A = (suite2, kid(pk(skS)), nonce, ts, ctM, ctX) in
  let U = (A, n, aenc(k, n, A, m)) in
  event Sent(pk(skS), nonce, ts, m);
  out(c, (U, sign(U, skS, ctxV2))).

let Receiver(skRm: kemsk, skRx: kemsk, pkS: pkey) =
  in(c, (U: bitstring, sg: bitstring));
  let (A: bitstring, n: bitstring, C: bitstring) = U in
  let (=suite2, =kid(pkS), nonce: bitstring, ts: bitstring, ctM: bitstring, ctX: bitstring) = A in
  if checksign(sg, U, pkS, ctxV2) then
  get seen(=pkS, =nonce) in 0 else
  insert seen(pkS, nonce);
  let k = kdf(comb(decaps(skRm, ctM), decaps(skRx, ctX), ctM, ctX)) in
  let m = adec(k, n, A, C) in
  event Recv(pkS, nonce, ts, m).

(* Legacy (suite 0x01) acceptor: signature with no context string. *)
let LegacyReceiver(pkS: pkey) =
  in(c, (U: bitstring, sg: bitstring));
  let (A: bitstring, n: bitstring, C: bitstring) = U in
  let (=suite1, =kid(pkS), ctM: bitstring) = A in
  if checksign(sg, U, pkS, ctxNone) then
  event AcceptLegacy(pkS, U).

process
  new skS: skey; new skRm: kemsk; new skRx: kemsk;
  out(c, (pk(skS), kemPub(skRm), kemPub(skRx)));
  LEAK_LINE
  ( (! in(c, m: bitstring); Sender(skS, kemPub(skRm), kemPub(skRx), m))
  | (! Sender(skS, kemPub(skRm), kemPub(skRx), secretMsg))
  | (! Receiver(skRm, skRx, pk(skS)))
  | (! LegacyReceiver(pk(skS))) )
