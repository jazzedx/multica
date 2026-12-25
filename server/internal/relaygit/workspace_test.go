package relaygit

import (
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
	"testing"
)

func TestWorkspaceGitLabInstance(t *testing.T) {
	for _, raw := range []string{"https://gitlab", "https://GitLab.Example.org/Case/Sensitive", "https://gitlab.test:8443/dev/git-lab", "https://10.0.2.12", "https://[fd00::123]:443"} {
		if !ValidWorkspaceInstance(raw) {
			t.Errorf("rejected %s", raw)
		}
	}
	for _, raw := range []string{"http://gitlab.test", "https://user@gitlab.test", "https://gitlab.test?", "https://gitlab.test#", "https://gitlab.test//dev", "https://gitlab.test/dev/..", "https://gitlab.test/dev%2fother", "https://gitlab.test:0", "https://gitlab.test:65536", "https://gitlab.test:", "https://[fe80::1%25eth0]", "https://localhost", "https://sub.localhost", "https://Sub.LOCALHOST", "https://[::ffff:127.0.0.1]", "https://169.254.169.254", "https://100.100.100.200", "https://[fd00:ec2::254]"} {
		if ValidWorkspaceInstance(raw) {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestWorkspaceGitLabOperations(t *testing.T) {
	base := relayprotocol.Request{Kind: "gitlab", Target: "https://git.example.com", Auth: relayprotocol.Auth{Mode: "personal", Username: "reader", Secret: "fixture"}}
	for _, tc := range []struct {
		operation, repository, activity, query string
		length                                 int64
		want                                   bool
	}{
		{"whoami", "", "", "", 0, true}, {"list_projects", "", "", "team", 0, true}, {"token_scopes", "", "", "", 0, true}, {"token_scopes", "team/project", "", "", 0, false}, {"repository_activity", "team/project", "/merge_requests/1/diffs?page=1&per_page=25", "", 0, true},
		{"discover_fetch", "team/project", "", "", 0, true}, {"discover_push", "team/project", "", "", 0, true}, {"fetch", "team/project", "", "", -1, true}, {"push", "team/project", "", "", 14, true},
		{"request", "", "", "", 0, false}, {"rpc", "", "", "", 0, false}, {"whoami", "team/project", "", "", 0, false}, {"whoami", "", "", "", 1, false}, {"fetch", "team/../project", "", "", -1, false}, {"push", "team/project", "/members", "", 0, false}, {"repository_activity", "team/project", "/members", "", 0, false}, {"discover_fetch", "team/project", "", "unconsumed", 0, false},
	} {
		r := base
		r.Operation = tc.operation
		r.Repository = tc.repository
		r.ActivityPath = tc.activity
		r.Query = tc.query
		r.ContentLength = tc.length
		if ValidWorkspaceRequest(r) != tc.want {
			t.Errorf("unexpected validation for %+v", tc)
		}
	}
	base.Operation = "whoami"
	for name, mutate := range map[string]func(*relayprotocol.Request){
		"missing identity": func(r *relayprotocol.Request) { r.Auth.Username = "" }, "empty credential": func(r *relayprotocol.Request) { r.Auth.Secret = "" }, "headers": func(r *relayprotocol.Request) { r.Auth.Headers = map[string]string{"X-Site": "test"} }, "mcp": func(r *relayprotocol.Request) { r.Kind = "mcp" }, "adapter": func(r *relayprotocol.Request) { r.Adapter = "adapter" }, "unknown auth": func(r *relayprotocol.Request) { r.Auth.Mode = "other" },
	} {
		r := base
		mutate(&r)
		if ValidWorkspaceRequest(r) {
			t.Error(name)
		}
	}
}
