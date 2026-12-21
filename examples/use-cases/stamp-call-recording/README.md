# Stamp a call recording and transcript: prove your copy is the original

**Problem:** a customer says "you told me X" and your recording and transcript are files you could have edited.
**What this does:** `vernot stamp` hashes each file as a stream, signs one message listing every file's name, kind, size and SHA-256, and optionally stamps it blind with VERNOT Cloud (Cloud sees a key id, a digest and a signature, never a file or its name). Later you re-hash the files against the record.

Works with the published `vernot` package (stamping a record is in 0.4.0 and later).

```sh
pip install vernot
vernot stamp call.wav call.txt --kind recording --subject "call CA1" --no-stamp   # drop --no-stamp to add a Cloud receipt
vernot verify record call.vernot-record.json --files ./ --trust trust.json
```

Change one byte of `call.txt` and the second command fails. Limits: it does not prove the transcript matches the audio or that speech-to-text was right, and a file stamped late only shows it existed then, so stamp when the record is captured.

Guide: https://vernot.dev/records.html · https://vernot.dev/blog/prove-what-was-said-stamp-any-record.html
