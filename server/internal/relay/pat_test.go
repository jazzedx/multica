package relay

import "testing"

func patRequest(auth Auth) Request {
	return Request{
		ResourceID:    "8e4a2f5a-64fa-4277-bac4-147bb097660a",
		Kind:          "mcp",
		Operation:     "rpc",
		Adapter:       "confluence",
		Auth:          auth,
		ContentLength: 2,
	}
}

func TestValidRequestAcceptsAPersonalAccessTokenAlone(t *testing.T) {
	request := patRequest(Auth{Mode: "personal", PAT: "tok-abc"})
	if !validRequest(request) {
		t.Fatal("a personal access token without an account pair must be accepted for an adapter call")
	}
}

func TestValidRequestRefusesTokenAndPasswordTogether(t *testing.T) {
	request := patRequest(Auth{Mode: "personal", Username: "demo", Secret: "secret", PAT: "tok-abc"})
	if validRequest(request) {
		t.Fatal("a personal access token must not travel with an account pair")
	}
}

func TestValidRequestRefusesAMalformedToken(t *testing.T) {
	for _, pat := range []string{" padded", "line\nbreak", "end "} {
		request := patRequest(Auth{Mode: "personal", PAT: pat})
		if validRequest(request) {
			t.Fatalf("personal access token %q must be refused", pat)
		}
	}
}

func TestValidRequestRefusesAPersonalAccessTokenOutsideAnAdapterCall(t *testing.T) {
	request := patRequest(Auth{Mode: "personal", PAT: "tok-abc"})
	request.Kind = "gitlab"
	if validRequest(request) {
		t.Fatal("a personal access token must not reach a git call")
	}
	request = patRequest(Auth{Mode: "fixed", PAT: "tok-abc"})
	if validRequest(request) {
		t.Fatal("a personal access token must not use fixed auth")
	}
}
