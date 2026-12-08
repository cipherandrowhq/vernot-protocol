package vernotwebhook

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/cloudflare/circl/sign/mldsa/mldsa44"
)

type delivery struct {
	Sender     string            `json:"sender"`
	EndpointID string            `json:"endpoint_id"`
	Headers    map[string]string `json:"headers"`
	Body       string            `json:"body"`
}

func loadVectors(t *testing.T) (keys []Key, first delivery) {
	raw, err := os.ReadFile("../vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Keys  []Key      `json:"keys"`
		Cases []delivery `json:"cases"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v.Keys, v.Cases[0]
}

func header(m map[string]string) http.Header {
	h := http.Header{}
	for k, v := range m {
		h.Set(k, v)
	}
	return h
}

// The seed-1 key is the vectors' key; a Go-signed delivery verifies, a changed one does not.
// VERNOT_EMIT=path writes the delivery for the Node and Python receivers to check.
func TestSignerAgainstVectors(t *testing.T) {
	keys, c := loadVectors(t)
	var seed [32]byte
	for i := range seed {
		seed[i] = 1
	}
	pk, sk := KeyFromSeed(seed)
	pkb, _ := pk.MarshalBinary()
	if base64.StdEncoding.EncodeToString(pkb) != keys[0].PublicKey {
		t.Fatal("seed key does not match vectors.json")
	}
	ts, _ := strconv.ParseInt(c.Headers["webhook-timestamp"], 10, 64)
	at := time.Unix(ts, 0)
	h, err := Signer{MLDSA: nil}.Sign(c.EndpointID, c.Headers["webhook-id"], at, []byte(c.Body))
	if err == nil || h != nil {
		t.Fatal("signed without an ML-DSA key")
	}
	_, err = Signer{MLDSA: []*mldsa44.PrivateKey{sk}}.Sign(c.EndpointID, "bad.id", at, []byte(c.Body))
	if err == nil {
		t.Fatal("accepted an id with a dot")
	}
	s := Signer{MLDSA: []*mldsa44.PrivateKey{sk}, HMACSecret: "whsec_" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32))}
	h, err = s.Sign(c.EndpointID, c.Headers["webhook-id"], at, []byte(c.Body))
	if err != nil {
		t.Fatal(err)
	}
	if !Verify(c.EndpointID, h, []byte(c.Body), keys, at) {
		t.Fatal("Go-signed delivery does not verify")
	}
	if Verify(c.EndpointID, h, []byte(c.Body+" "), keys, at) || Verify("ep_other", h, []byte(c.Body), keys, at) {
		t.Fatal("changed delivery verified")
	}
	if p := os.Getenv("VERNOT_EMIT"); p != "" {
		out, _ := json.MarshalIndent(delivery{"go", c.EndpointID, map[string]string{
			"webhook-id": h.Get("webhook-id"), "webhook-timestamp": h.Get("webhook-timestamp"), "webhook-signature": h.Get("webhook-signature"),
		}, c.Body}, "", "  ")
		if err := os.WriteFile(p, append(out, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// VERNOT_CROSS=path1,path2 checks deliveries signed by the other senders.
func TestCrossSenders(t *testing.T) {
	keys, _ := loadVectors(t)
	paths := os.Getenv("VERNOT_CROSS")
	if paths == "" {
		t.Skip("VERNOT_CROSS not set")
	}
	for _, p := range bytes.Split([]byte(paths), []byte(",")) {
		raw, err := os.ReadFile(string(p))
		if err != nil {
			t.Fatal(err)
		}
		var d delivery
		if err := json.Unmarshal(raw, &d); err != nil {
			t.Fatal(err)
		}
		ts, _ := strconv.ParseInt(d.Headers["webhook-timestamp"], 10, 64)
		if !Verify(d.EndpointID, header(d.Headers), []byte(d.Body), keys, time.Unix(ts, 0)) {
			t.Errorf("%s delivery does not verify", d.Sender)
		}
	}
}
