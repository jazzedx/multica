package migrations

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// The issue sync trigger must record the handler before and after the change
// and the issue that caused it, so the feedback timeline can show the result.
func TestFeedbackEventChangeDetails(t *testing.T) {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		t.Skip("integration test requires Postgres at DATABASE_URL")
	}
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.Background())
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	schema := pgx.Identifier{"feedback_event_change_details_" + uuid.NewString()}.Sanitize()
	exec("CREATE SCHEMA " + schema)
	exec("SET LOCAL search_path = " + schema)
	exec(`
		CREATE TABLE workspace (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text);
		CREATE TABLE member (workspace_id uuid, user_id uuid, role text DEFAULT 'member');
		CREATE TABLE issue (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, project_id uuid,
			status text DEFAULT 'in_progress', assignee_type text, assignee_id uuid);
		CREATE TABLE project (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, visibility text);
		CREATE TABLE issue_status (workspace_id uuid, key text, category text);
		CREATE FUNCTION issue_effective_status(p_workspace_id uuid, p_status text)
			RETURNS text LANGUAGE sql AS $$ SELECT p_status $$;
	`)
	applyMigrationFile(t, ctx, tx, "90878_experience_feedback.up.sql")
	applyMigrationFile(t, ctx, tx, "90886_feedback_additional_issues.up.sql")
	applyMigrationFile(t, ctx, tx, "90887_feedback_issue_sync.up.sql")
	applyMigrationFile(t, ctx, tx, "90916_feedback_issue_sync_predicate.up.sql")
	applyMigrationFile(t, ctx, tx, "90941_feedback_member_handler.up.sql")
	applyMigrationFile(t, ctx, tx, "90950_feedback_event_change_details.up.sql")

	ws := uuid.NewString()
	human1, human2 := uuid.NewString(), uuid.NewString()
	exec("INSERT INTO workspace (id, slug) VALUES ($1, 'vertex-ai')", ws)
	exec("INSERT INTO member (workspace_id, user_id) VALUES ($1, $2), ($1, $3)", ws, human1, human2)

	var issueA, issueB uuid.UUID
	if err := tx.QueryRow(ctx, `INSERT INTO issue (workspace_id, assignee_type, assignee_id)
		VALUES ($1, 'member', $2) RETURNING id`, ws, human1).Scan(&issueA); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(ctx, `INSERT INTO issue (workspace_id, assignee_type, assignee_id)
		VALUES ($1, 'member', $2) RETURNING id`, ws, human1).Scan(&issueB); err != nil {
		t.Fatal(err)
	}

	var unassignedID, assignedID uuid.UUID
	if err := tx.QueryRow(ctx, `INSERT INTO experience_feedback
		(workspace_id, type_key, number, title, scene_key, reporter_user_id, status,
		 handler_type, handler_id, linked_issue_id)
		VALUES ($1, 'problem', 1, 'unassigned', 'feedback.hub', gen_random_uuid(), 'in_progress',
		        NULL, NULL, $2)
		RETURNING id`, ws, issueA).Scan(&unassignedID); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(ctx, `INSERT INTO experience_feedback
		(workspace_id, type_key, number, title, scene_key, reporter_user_id, status,
		 handler_type, handler_id, linked_issue_id)
		VALUES ($1, 'problem', 2, 'assigned', 'feedback.hub', gen_random_uuid(), 'in_progress',
		        'member', $2, $3)
		RETURNING id`, ws, human1, issueB).Scan(&assignedID); err != nil {
		t.Fatal(err)
	}

	exec("UPDATE issue SET assignee_id = $1 WHERE id = $2", human2, issueA)
	exec("UPDATE issue SET assignee_id = $1 WHERE id = $2", human2, issueB)

	checkPayload := func(feedbackID uuid.UUID, wantFromType, wantFromID, wantToType, wantToID string, issueID uuid.UUID) {
		t.Helper()
		var action, fromType, fromHandler, toType, toHandler, issue string
		if err := tx.QueryRow(ctx, `
			SELECT payload->>'action', COALESCE(payload->>'from_handler_type',''),
			       COALESCE(payload->>'from_handler_id',''), COALESCE(payload->>'handler_type',''),
			       COALESCE(payload->>'handler_id',''), COALESCE(payload->>'issue_id','')
			FROM experience_feedback_event
			WHERE feedback_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, feedbackID).
			Scan(&action, &fromType, &fromHandler, &toType, &toHandler, &issue); err != nil {
			t.Fatal(err)
		}
		if action != "sync_issue" {
			t.Fatalf("action = %q, want sync_issue", action)
		}
		if fromType != wantFromType || fromHandler != wantFromID || toType != wantToType || toHandler != wantToID {
			t.Fatalf("handler payload = %q %q → %q %q, want %q %q → %q %q",
				fromType, fromHandler, toType, toHandler, wantFromType, wantFromID, wantToType, wantToID)
		}
		if issue != issueID.String() {
			t.Fatalf("issue_id = %q, want %s", issue, issueID)
		}
	}
	checkPayload(unassignedID, "", "", "member", human2, issueA)
	checkPayload(assignedID, "member", human1, "member", human2, issueB)
}
