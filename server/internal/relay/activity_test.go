package relay

import "testing"

func TestRepositoryActivityDispatchScope(t *testing.T) {
	r := Request{ResourceID: "20000000-0000-4000-a000-000000000001", Kind: "gitlab", Operation: "repository_activity", Repository: "group/sub/project", ActivityPath: "/merge_requests/1/commits?page=1&per_page=25", Target: "https://gitlab.example", Auth: Auth{Mode: "personal"}}
	if !validRequest(r) {
		t.Fatal("valid activity request rejected")
	}
	for name, change := range map[string]func(*Request){
		"activity path for another operation": func(r *Request) { r.Operation = "whoami" },
		"other kind":                          func(r *Request) { r.Kind = "mcp" },
		"adapter":                             func(r *Request) { r.Adapter = "custom" },
		"missing target":                      func(r *Request) { r.Target = "" },
		"query":                               func(r *Request) { r.Query = "other" },
		"git negotiation":                     func(r *Request) { r.VersionTwo = true },
		"streamed body":                       func(r *Request) { r.ContentLength = -1 },
		"request body":                        func(r *Request) { r.ContentLength = 1 },
		"custom headers":                      func(r *Request) { r.Auth.Headers = map[string]string{"X-Other": "value"} },
		"unscoped repository":                 func(r *Request) { r.Repository = "1" },
		"unrelated route":                     func(r *Request) { r.ActivityPath = "/groups" },
	} {
		t.Run(name, func(t *testing.T) {
			bad := r
			change(&bad)
			if validRequest(bad) {
				t.Error("invalid activity request accepted")
			}
		})
	}
}
