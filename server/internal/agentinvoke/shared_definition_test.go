package agentinvoke

import (
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func testUUID() pgtype.UUID { return pgtype.UUID{Bytes: uuid.New(), Valid: true} }

func TestDefinitionReadable(t *testing.T) {
	author, owner, other := testUUID(), testUUID(), testUUID()
	source := db.Agent{ID: testUUID(), OwnerID: author, ShareDefinition: true, PermissionMode: "public_to"}
	personal := db.Agent{ID: testUUID(), OwnerID: owner, DefinitionSourceID: source.ID}
	workspace := []db.AgentInvocationTarget{{TargetType: "workspace"}}
	with := func(edit func(*db.Agent)) db.Agent { s := source; edit(&s); return s }
	for _, tc := range []struct {
		name     string
		source   db.Agent
		personal db.Agent
		active   bool
		targets  []db.AgentInvocationTarget
		want     bool
	}{
		{"workspace target", source, personal, true, workspace, true},
		{"member target names the owner", source, personal, true, []db.AgentInvocationTarget{{TargetType: "member", TargetID: owner}}, true},
		{"member target names someone else", source, personal, true, []db.AgentInvocationTarget{{TargetType: "member", TargetID: other}}, false},
		{"team target", source, personal, true, []db.AgentInvocationTarget{{TargetType: "team", TargetID: owner}}, false},
		{"guest or former owner", source, personal, false, workspace, false},
		{"sharing stopped", with(func(s *db.Agent) { s.ShareDefinition = false }), personal, true, workspace, false},
		{"archived source", with(func(s *db.Agent) { s.ArchivedAt = pgtype.Timestamptz{Valid: true} }), personal, true, workspace, false},
		{"private source", with(func(s *db.Agent) { s.PermissionMode = "private" }), personal, true, workspace, false},
		{"source is itself a copy", with(func(s *db.Agent) { s.DefinitionSourceID = testUUID() }), personal, true, workspace, false},
		{"same owner", with(func(s *db.Agent) { s.OwnerID = owner }), personal, true, workspace, false},
		{"another source", source, db.Agent{OwnerID: owner, DefinitionSourceID: testUUID()}, true, workspace, false},
	} {
		if got := DefinitionReadable(tc.source, tc.personal, tc.active, tc.targets); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}
