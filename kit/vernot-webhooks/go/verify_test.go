package vernotwebhook

import (
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"testing"
	"time"
)

func TestVectors(t *testing.T) {
	raw, err := os.ReadFile("../vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Keys  []Key `json:"keys"`
		Cases []struct {
			Name       string            `json:"name"`
			EndpointID string            `json:"endpoint_id"`
			Headers    map[string]string `json:"headers"`
			Body       string            `json:"body"`
			Expect     bool              `json:"expect"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	for _, c := range v.Cases {
		h := http.Header{}
		for k, val := range c.Headers {
			h.Set(k, val)
		}
		ts, _ := strconv.ParseInt(c.Headers["webhook-timestamp"], 10, 64)
		if got := Verify(c.EndpointID, h, []byte(c.Body), v.Keys, time.Unix(ts, 0)); got != c.Expect {
			t.Errorf("%s: got %v want %v", c.Name, got, c.Expect)
		}
	}
}
