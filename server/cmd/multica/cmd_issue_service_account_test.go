package main

import "testing"

// The workspace service account is never offered when a member is resolved by
// name; rows from older servers without a kind are people.
func TestMemberCandidatesSkipServiceAccount(t *testing.T) {
	got := memberCandidates([]map[string]any{
		{"user_id": "u-1", "name": "Alice", "email": "alice@example.com", "kind": "human"},
		{"user_id": "u-2", "name": "Self-hosted cloud", "email": "svc@service.multica.invalid", "kind": "service"},
		{"user_id": "u-3", "name": "Bob", "email": "bob@example.com"},
	})
	if len(got) != 2 || got[0].ID != "u-1" || got[1].ID != "u-3" {
		t.Fatalf("candidates: %+v", got)
	}
}
