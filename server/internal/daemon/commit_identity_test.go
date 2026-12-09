package daemon

import (
	"encoding/json"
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
