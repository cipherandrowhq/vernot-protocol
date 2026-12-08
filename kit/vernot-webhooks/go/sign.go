package vernotwebhook

import (
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cloudflare/circl/sign/mldsa/mldsa44"
)

// MaxTokens is the most signatures one webhook-signature header may carry.
const MaxTokens = 16

// Signer holds a sender's current keys. During a rotation, put both ML-DSA keys in MLDSA.
type Signer struct {
	// MLDSA are ML-DSA-44 keys (vn1 tokens). At least one is required.
	MLDSA []*mldsa44.PrivateKey
	// Ed25519 keys add v2a tokens, for receivers on the hybrid policy. Optional.
	Ed25519 []ed25519.PrivateKey
	// HMACSecret (whsec_...) adds a Standard Webhooks v1 token for receivers not yet on VERNOT. Optional.
	HMACSecret string
}

// KeyFromSeed derives an ML-DSA-44 key pair from a 32-byte seed (FIPS 204 ML-DSA.KeyGen_internal).
func KeyFromSeed(seed [32]byte) (*mldsa44.PublicKey, *mldsa44.PrivateKey) {
	return mldsa44.NewKeyFromSeed(&seed)
}

// Digest is D = SHA-256(endpoint_id "." msg_id "." timestamp "." body), what vn1 and v2a sign.
func Digest(endpointID, msgID string, timestamp int64, body []byte) ([32]byte, error) {
	if !idRe.MatchString(endpointID) || !idRe.MatchString(msgID) {
		return [32]byte{}, errors.New("invalid_message: endpoint id and msg id must match [A-Za-z0-9_:-]{1,256}")
	}
	if timestamp < 0 || timestamp >= 1e15 {
		return [32]byte{}, errors.New("invalid_message: timestamp")
	}
	return sha256.Sum256(append([]byte(endpointID+"."+msgID+"."+strconv.FormatInt(timestamp, 10)+"."), body...)), nil
}

// Sign returns the three headers for one delivery. Pass the body bytes you will send.
// Retries reuse msgID with a new timestamp. A zero timestamp means now.
func (s Signer) Sign(endpointID, msgID string, timestamp time.Time, body []byte) (http.Header, error) {
	if len(s.MLDSA) == 0 {
		return nil, errors.New("invalid_keys: at least one ml-dsa-44 key is required")
	}
	if timestamp.IsZero() {
		timestamp = time.Now()
	}
	ts := timestamp.Unix()
	d, err := Digest(endpointID, msgID, ts, body)
	if err != nil {
		return nil, err
	}
	var tokens []string
	for _, k := range s.MLDSA {
		sig := make([]byte, mldsa44.SignatureSize)
		if err := mldsa44.SignTo(k, d[:], ctx, true, sig); err != nil {
			return nil, err
		}
		tokens = append(tokens, "vn1,"+base64.StdEncoding.EncodeToString(sig))
	}
	for _, k := range s.Ed25519 {
		tokens = append(tokens, "v2a,"+base64.StdEncoding.EncodeToString(ed25519.Sign(k, d[:])))
	}
	if s.HMACSecret != "" {
		raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(s.HMACSecret, "whsec_"))
		if err != nil || len(raw) < 24 {
			return nil, errors.New("invalid_secret: whsec_ base64, 24 bytes or more")
		}
		mac := hmac.New(sha256.New, raw)
		mac.Write([]byte(msgID + "." + strconv.FormatInt(ts, 10) + "."))
		mac.Write(body)
		tokens = append(tokens, "v1,"+base64.StdEncoding.EncodeToString(mac.Sum(nil)))
	}
	if len(tokens) > MaxTokens {
		return nil, errors.New("invalid_keys: too many signatures")
	}
	h := http.Header{}
	h.Set("webhook-id", msgID)
	h.Set("webhook-timestamp", strconv.FormatInt(ts, 10))
	h.Set("webhook-signature", strings.Join(tokens, " "))
	return h, nil
}
