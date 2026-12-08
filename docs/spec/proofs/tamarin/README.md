# Tamarin models, proofs v1 (kept for history)

`vernot-bqe.spthy` (suites 0x02/0x03, a never-expiring seen-set) and
`vernot-bqe-expiry.spthy` (seen-set expiry, one global clock) are superseded by
`../v2/`. Their results, what they do and do not show, and how to run them are in
`../README.md`, which is the status of record. In short: two lemmas of the main model
are not meaningful (`no_replay` restates a restriction, `no_legacy_accept` is
vacuous), and neither model has a key registry, key compromise with revocation,
type/confidence/flags in the events, NQ, or suite 0x04.

Outputs: `out-tamarin.txt` and `out-mutants.txt` (`./run.sh`), `results-expiry.md`
(`./run-expiry.sh`), all from Tamarin 1.12.0 with Maude 3.5.1.
