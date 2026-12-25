package relayprotocol

import "testing"

func TestServerCallScope(t *testing.T) {
	base := Request{Kind: "server", Auth: Auth{Mode: "fixed"}, ContentLength: 1}
	for _, op := range []string{"test", "list", "read", "sample"} {
		base.Operation = op
		if !base.ValidServerCall() {
			t.Fatalf("%s rejected", op)
		}
	}
	for name, change := range map[string]func(*Request){
		"other resource":      func(r *Request) { r.Kind = "gitlab" },
		"arbitrary operation": func(r *Request) { r.Operation = "shell" },
		"personal auth":       func(r *Request) { r.Auth.Mode = "personal" },
		"metadata credential": func(r *Request) { r.Auth.Secret = "dummy" },
		"headers":             func(r *Request) { r.Auth.Headers = map[string]string{"X-Example": "value"} },
		"override user":       func(r *Request) { r.Auth.Username = "other" },
		"override target":     func(r *Request) { r.Target = "other.example" },
		"override adapter":    func(r *Request) { r.Adapter = "ones" },
		"query":               func(r *Request) { r.Query = "value" },
		"repository":          func(r *Request) { r.Repository = "project" },
		"git negotiation":     func(r *Request) { r.VersionTwo = true },
		"unbounded body":      func(r *Request) { r.ContentLength = -1 },
		"oversized body":      func(r *Request) { r.ContentLength = MaxServerCallBytes + 1 },
	} {
		r := base
		change(&r)
		if r.ValidServerCall() {
			t.Errorf("accepted %s", name)
		}
	}
}
