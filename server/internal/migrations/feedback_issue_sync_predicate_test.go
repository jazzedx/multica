package migrations

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Migration 90916 only rewrites how feedback_on_issue_change finds linked
// feedback (additional_issue_ids @> ARRAY[id], which the 90915 GIN index can
// serve). Deleting a primary or an additional issue must still update the
// feedback exactly as the 90887 body did, and both directions must apply.
func TestFeedbackIssueSyncPredicate(t *testing.T) {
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
	exec := func(sql string) {
		t.Helper()
		if _, err := tx.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	schema := pgx.Identifier{"feedback_issue_sync_" + uuid.NewString()}.Sanitize()
	exec("CREATE SCHEMA " + schema)
	exec("SET LOCAL search_path = " + schema)
	exec(`
		CREATE TABLE issue (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, project_id uuid,
			status text DEFAULT 'todo', assignee_type text, assignee_id uuid, label text);
		CREATE TABLE project (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, visibility text);
		CREATE TABLE issue_status (workspace_id uuid, key text, category text);
	`)
	applyMigrationFile(t, ctx, tx, "90878_experience_feedback.up.sql")
	applyMigrationFile(t, ctx, tx, "90886_feedback_additional_issues.up.sql")
	applyMigrationFile(t, ctx, tx, "90887_feedback_issue_sync.up.sql")
	applyMigrationFile(t, ctx, tx, "90916_feedback_issue_sync_predicate.down.sql")
	applyMigrationFile(t, ctx, tx, "90916_feedback_issue_sync_predicate.up.sql")
	exec(`
		INSERT INTO issue (workspace_id, label)
		SELECT ws, label FROM (VALUES ('00000000-0000-4000-8000-000000000001'::uuid)) w(ws)
		CROSS JOIN (VALUES ('primary'), ('second'), ('third')) v(label);
		INSERT INTO experience_feedback
			(workspace_id, type_key, number, title, scene_key, reporter_user_id, status,
			 linked_issue_id, additional_issue_ids)
		SELECT p.workspace_id, 'problem', 1, 'linked', 'test', gen_random_uuid(), 'accepted', p.id,
			ARRAY[(SELECT id FROM issue WHERE label = 'second'), (SELECT id FROM issue WHERE label = 'third')]
		FROM issue p WHERE p.label = 'primary';
		DELETE FROM issue WHERE label = 'third';
		DELETE FROM issue WHERE label = 'primary';
	`)
	var ok bool
	if err := tx.QueryRow(ctx, `
		SELECT f.linked_issue_id = (SELECT id FROM issue WHERE label = 'second')
			AND cardinality(f.additional_issue_ids) = 0
			AND (SELECT count(*) FROM experience_feedback_event e WHERE e.feedback_id = f.id) = 1
		FROM experience_feedback f
	`).Scan(&ok); err != nil || !ok {
		t.Fatalf("feedback after deleting its additional and primary issues: ok=%v err=%v", ok, err)
	}
}
