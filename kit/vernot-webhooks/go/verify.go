// Package vernotwebhook verifies VERNOT signed webhooks (vn1 tokens, ML-DSA-44).
// Pass the raw body exactly as received and your own endpoint id (from your config).
package vernotwebhook

import (
	"crypto/sha256"
	"encoding/base64"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/cloudflare/circl/sign/mldsa/mldsa44"
)

var (
	ctx       = []byte("vernot-webhook-v1")
	idRe      = regexp.MustCompile(`^[A-Za-z0-9_:\-]{1,256}$`)
	tsRe      = regexp.MustCompile(`^[0-9]{1,15}$`)
	Tolerance = 300 * time.Second
)

// Key is one entry of the sender's key set.
type Key struct {
	Kid       string `json:"kid"`
	Alg       string `json:"alg"`
	PublicKey string `json:"public_key"`
	Status    string `json:"status,omitempty"`
}

// Verify returns true when a vn1 signature from one of keys covers this delivery.
// Then dedupe on (endpointID, webhook-id): reply 2xx to a repeat you already handled.
func Verify(endpointID string, h http.Header, body []byte, keys []Key, now time.Time) bool {
	id, ts, sigs := h.Get("webhook-id"), h.Get("webhook-timestamp"), h.Get("webhook-signature")
	if !idRe.MatchString(id) || !idRe.MatchString(endpointID) || !tsRe.MatchString(ts) || sigs == "" {
		return false
	}
	t, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || math.Abs(float64(now.Unix()-t)) > Tolerance.Seconds() {
		return false
	}
	sum := sha256.Sum256(append([]byte(endpointID+"."+id+"."+ts+"."), body...))
	var pks []*mldsa44.PublicKey
	for _, k := range keys {
		if k.Alg != "ml-dsa-44" || k.Status == "revoked" {
			continue
		}
		raw, err := base64.StdEncoding.DecodeString(k.PublicKey)
		if err != nil {
			continue
		}
		var pk mldsa44.PublicKey
		if pk.UnmarshalBinary(raw) == nil {
			pks = append(pks, &pk)
		}
	}
	tokens := strings.Fields(sigs)
	if len(tokens) > 16 {
		tokens = tokens[:16]
	}
	for _, tok := range tokens {
		if !strings.HasPrefix(tok, "vn1,") {
			continue
		}
		sig, err := base64.StdEncoding.DecodeString(tok[4:])
		if err != nil {
			continue
		}
		for _, pk := range pks {
			if mldsa44.Verify(pk, sum[:], ctx, sig) {
				return true
			}
		}
	}
	return false
}
