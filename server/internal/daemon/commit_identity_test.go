package daemon

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/daemon/repocache"
)

func TestTaskCommitIdentity(t *testing.T) {
	cases := []struct {
		name  string
		claim string
		want  repocache.CommitIdentity
	}{
		{"requester", `{"initiator_name":"Yang","initiator_email":"yang@example.com","attribution":{"precise":true,"initiator":{"name":"Yang","email":"yang@example.com"}}}`, repocache.CommitIdentity{Name: "Yang", Email: "yang@example.com"}},
		{"requester without name", `{"initiator_email":"yang@example.com"}`, repocache.CommitIdentity{Name: "yang@example.com", Email: "yang@example.com"}},
		{"autopilot rule owner", `{"attribution":{"source":"rule_owner","precise":true,"initiator":{"id":"u1","name":"Owner","email":"owner@example.com"}}}`, repocache.CommitIdentity{Name: "Owner", Email: "owner@example.com"}},
		{"degraded attribution", `{"attribution":{"source":"owner_fallback","precise":false,"initiator":{"name":"Owner","email":"owner@example.com"}}}`, repocache.CommitIdentity{}},
		{"unattributed", `{}`, repocache.CommitIdentity{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var task Task
			if err := json.Unmarshal([]byte(tc.claim), &task); err != nil {
				t.Fatal(err)
			}
			if got := taskCommitIdentity(task); got != tc.want {
				t.Fatalf("identity = %#v, want %#v", got, tc.want)
			}
		})
	}
}

func TestApplyCommitIdentityEnv(t *testing.T) {
	cases := []struct {
		name      string
		claim     string
		wantName  string
		wantEmail string
	}{
		{"requester", `{"initiator_name":"Yang","initiator_email":"yang@example.com"}`, "Yang", "yang@example.com"},
		{"requester without name", `{"initiator_email":"yang@example.com"}`, "yang@example.com", "yang@example.com"},
		{"autopilot rule owner", `{"attribution":{"source":"rule_owner","precise":true,"initiator":{"name":"Owner","email":"owner@example.com"}}}`, "Owner", "owner@example.com"},
		{"degraded attribution keeps the inherited identity", `{"attribution":{"source":"owner_fallback","precise":false,"initiator":{"name":"Owner","email":"owner@example.com"}}}`, "vertex-admin", "vertex-admin@poisson.ai"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var task Task
			if err := json.Unmarshal([]byte(tc.claim), &task); err != nil {
				t.Fatal(err)
			}
			env := map[string]string{
				"PATH":                "/bin",
				"GIT_AUTHOR_NAME":     "vertex-admin",
				"GIT_AUTHOR_EMAIL":    "vertex-admin@poisson.ai",
				"GIT_COMMITTER_NAME":  "vertex-admin",
				"GIT_COMMITTER_EMAIL": "vertex-admin@poisson.ai",
			}
			applyCommitIdentityEnv(env, task)
			if got := env["GIT_AUTHOR_NAME"]; got != tc.wantName {
				t.Fatalf("GIT_AUTHOR_NAME = %q, want %q", got, tc.wantName)
			}
			if got := env["GIT_AUTHOR_EMAIL"]; got != tc.wantEmail {
				t.Fatalf("GIT_AUTHOR_EMAIL = %q, want %q", got, tc.wantEmail)
			}
			if got := env["GIT_COMMITTER_NAME"]; got != tc.wantName {
				t.Fatalf("GIT_COMMITTER_NAME = %q, want %q", got, tc.wantName)
			}
			if got := env["GIT_COMMITTER_EMAIL"]; got != tc.wantEmail {
				t.Fatalf("GIT_COMMITTER_EMAIL = %q, want %q", got, tc.wantEmail)
			}
			if env["PATH"] != "/bin" {
				t.Fatal("unrelated env dropped")
			}
		})
	}
}

func TestBuildCodeHostTokenBlock(t *testing.T) {
	if block := buildCodeHostTokenBlock(Task{}); block != "" {
		t.Fatalf("block rendered without a missing token: %q", block)
	}
	if block := buildCodeHostTokenBlock(Task{CodeHostTokenMissing: []string{"  "}}); block != "" {
		t.Fatalf("block rendered for a blank instance: %q", block)
	}
	block := buildCodeHostTokenBlock(Task{CodeHostTokenMissing: []string{"https://gitea.example.test"}})
	for _, want := range []string{
		"[Code host token missing]",
		"https://gitea.example.test",
		"Do not commit, push, open a pull request or merge one",
		"Settings → Connected accounts",
	} {
		if !strings.Contains(block, want) {
			t.Fatalf("block %q missing %q", block, want)
		}
	}
	if blocks := perTurnContextBlocks(Task{IssueID: "a1b2c3d4-e5f6-7890-abcd-ef1234567890", CodeHostTokenMissing: []string{"https://gitea.example.test"}}, promptOpts{}); !strings.Contains(blocks, "[Code host token missing]") {
		t.Fatal("per-turn blocks dropped the missing token warning")
	}
}
