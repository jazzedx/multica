package relay

import "testing"

// A token scope lookup is a plain GitLab read: no adapter and the token
// travels as the credential rather than as a personal login.
func TestValidRequestAcceptsTokenScopes(t *testing.T) {
	base := Request{
		ResourceID: "8e4a2f5a-64fa-4277-bac4-147bb097660a",
		Kind:       "gitlab",
		Operation:  "token_scopes",
		Auth:       Auth{Mode: "token", Username: "oauth2", Secret: "fixture"},
	}
	if !validRequest(base) {
		t.Fatal("a token scope lookup must be accepted")
	}
	for name, mutate := range map[string]func(*Request){
		"adapter":         func(r *Request) { r.Adapter = "ones" },
		"unexpected mode": func(r *Request) { r.Auth.Mode = "other" },
	} {
		r := base
		mutate(&r)
		if validRequest(r) {
			t.Errorf("%s must be refused for a token scope lookup", name)
		}
	}
	other := base
	other.Kind = "mcp"
	if validRequest(other) {
		t.Fatal("a token scope lookup must stay on the GitLab kind")
	}
}
