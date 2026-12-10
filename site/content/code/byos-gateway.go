// Bring your own stack guide, Go: sign through the local gateway and read the stamp headers.
// Run: SIGN_TOKEN=... PARTNER_KEY_ID=... go run byos-gateway.go  (prints "200 stamped" and the receipt header)
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
)

func main() {
	body, _ := json.Marshal(map[string]any{
		"message": map[string]any{"content": "Pay invoice INV-2209"},
		"to":      os.Getenv("PARTNER_KEY_ID"),
	})
	req, _ := http.NewRequest("POST", "http://127.0.0.1:8787/v1/sign", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+os.Getenv("SIGN_TOKEN"))
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	signed, _ := io.ReadAll(res.Body) // {"envelope": {...}}: send it to your partner as is
	fmt.Println(res.StatusCode, res.Header.Get("vernot-stamp"))
	fmt.Println(res.Header.Get("vernot-receipt"), len(signed), "bytes")
}
