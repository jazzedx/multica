package handler

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestServiceAccountExcludedFromCounts(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	ctx := context.Background()
	wsID := parseUUID(env.workspaceID)
	before, err := testHandler.Queries.CountWorkspaceMemberSlots(ctx, wsID)
	if err != nil {
		t.Fatal(err)
	}
	out := env.enable(t)
	svc := parseUUID(out.Account.UserID)
	// Password sign-in never resolves the placeholder address.
	if _, err := testHandler.Queries.ResolvePasswordIdentity(ctx, out.Account.Email); err == nil {
		t.Fatal("password identity resolved a service account")
	}

	after, err := testHandler.Queries.CountWorkspaceMemberSlots(ctx, wsID)
	if err != nil {
		t.Fatal(err)
	}
	if after.Members != before.Members {
		t.Fatalf("service account took a member slot: %d -> %d", before.Members, after.Members)
	}
	if got := testHandler.workspaceHumanMemberCount(ctx, env.workspaceID); got != int(before.Members) {
		t.Fatalf("billing human members: %d", got)
	}

	humans, err := testHandler.Queries.ListHumanMembers(ctx, wsID)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range humans {
		if m.UserID == svc {
			t.Fatal("@all fan-out includes the service account")
		}
	}
	if len(humans) != 3 {
		t.Fatalf("human members: %d", len(humans))
	}

	count, err := testHandler.Queries.CountWorkspaceMembers(ctx, wsID)
	if err != nil || count != 3 {
		t.Fatalf("account-deletion member count: %d %v", count, err)
	}
	rows, err := testHandler.Queries.ListAccountDeletionWorkspaces(ctx, parseUUID(env.member))
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.WorkspaceID == wsID && row.MemberCount != 3 {
			t.Fatalf("deletion preflight member count: %d", row.MemberCount)
		}
	}
	candidates, err := testHandler.Queries.ListOwnerSuccessorCandidates(ctx, db.ListOwnerSuccessorCandidatesParams{
		WorkspaceID: wsID, UserID: parseUUID(testUserID),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range candidates {
		if c.UserID == svc {
			t.Fatal("service account offered as the next owner")
		}
	}
}

func TestServiceAccountCannotBeAssigned(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	req := newRequest(http.MethodPost, "/", nil)
	req.Header.Set("X-User-ID", env.admin)
	status, msg := testHandler.validateAssigneePair(context.Background(), req, env.workspaceID,
		pgtype.Text{String: "member", Valid: true}, parseUUID(out.Account.UserID))
	if status != http.StatusBadRequest {
		t.Fatalf("service assignee: %d %q", status, msg)
	}
	if status, msg := testHandler.validateAssigneePair(context.Background(), req, env.workspaceID,
		pgtype.Text{String: "member", Valid: true}, parseUUID(env.member)); status != 0 {
		t.Fatalf("human assignee rejected: %d %q", status, msg)
	}
}

// The workload roster ranks people; the service account is not one of them.
func TestServiceAccountLeftOutOfWorkloadRoster(t *testing.T) {
	env := newServiceAccountTestEnv(t)
	out := env.enable(t)
	now := time.Now()
	rows, err := testHandler.Queries.ListDashboardWorkload(context.Background(), db.ListDashboardWorkloadParams{
		WorkspaceID:    parseUUID(env.workspaceID),
		HiddenAgentIds: []pgtype.UUID{},
		Since:          pgtype.Timestamptz{Time: now.AddDate(0, 0, -7), Valid: true},
		Until:          pgtype.Timestamptz{Time: now, Valid: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	people := map[string]bool{}
	for _, row := range rows {
		if row.Kind == "member" {
			people[uuidToString(row.SubjectID)] = true
		}
	}
	if people[out.Account.UserID] {
		t.Fatal("workload roster lists the service account")
	}
	for _, id := range []string{testUserID, env.admin, env.member} {
		if !people[id] {
			t.Fatalf("workload roster misses member %s", id)
		}
	}
}
