package migrations

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// A feedback handler is always a person. Migration 941 must stop the sync
// function from copying an agent assignee into handler_id and repair rows
// that already hold an agent.
func TestFeedbackMemberHandler(t *testing.T) {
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
	schema := pgx.Identifier{"feedback_member_handler_" + uuid.NewString()}.Sanitize()
	exec("CREATE SCHEMA " + schema)
	exec("SET LOCAL search_path = " + schema)
	exec(`
		CREATE TABLE workspace (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text);
		CREATE TABLE member (workspace_id uuid, user_id uuid, role text DEFAULT 'member');
		CREATE TABLE issue (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, project_id uuid,
			status text DEFAULT 'done', assignee_type text, assignee_id uuid, label text);
		CREATE TABLE project (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, visibility text);
		CREATE TABLE issue_status (workspace_id uuid, key text, category text);
		CREATE FUNCTION issue_effective_status(p_workspace_id uuid, p_status text)
			RETURNS text LANGUAGE sql AS $$ SELECT p_status $$;
	`)
	applyMigrationFile(t, ctx, tx, "878_experience_feedback.up.sql")
	applyMigrationFile(t, ctx, tx, "886_feedback_additional_issues.up.sql")
	applyMigrationFile(t, ctx, tx, "887_feedback_issue_sync.up.sql")
	applyMigrationFile(t, ctx, tx, "941_feedback_member_handler.up.sql")
	applyMigrationFile(t, ctx, tx, "941_feedback_member_handler.up.sql")

	human, human2, agent := uuid.NewString(), uuid.NewString(), uuid.NewString()
	ws := uuid.NewString()
	exec("INSERT INTO workspace (id, slug) VALUES ($1, 'vertex-ai')", ws)
	exec("INSERT INTO member (workspace_id, user_id) VALUES ($1, $2), ($1, $3)", ws, human, human2)
	exec(`INSERT INTO issue (workspace_id, assignee_type, assignee_id, label)
		VALUES ($1,'agent',$2,'agent1'), ($1,'agent',$2,'agent2'), ($1,'agent',$2,'keeping'),
		       ($1,'agent',$2,'becomes-member'), ($1,'member',$3,'to-agent')`, ws, agent, human2)
	exec(`
		INSERT INTO experience_feedback
			(workspace_id, type_key, number, title, scene_key, reporter_user_id, status,
			 handler_type, handler_id, linked_issue_id)
		SELECT $1, 'problem', n, title, 'test', gen_random_uuid(), 'accepted', handler_type, handler_id, i.id
		FROM (VALUES
			(1,'restores-person','agent',$2::uuid,'agent1'),
			(2,'no-history','agent',$2::uuid,'agent2'),
			(3,'keeps-person','member',$3::uuid,'keeping'),
			(4,'unassigned','agent',$2::uuid,'becomes-member'),
			(5,'person-to-agent','member',$3::uuid,'to-agent')
		) cases(n,title,handler_type,handler_id,label)
		JOIN issue i ON i.label=cases.label
	`, ws, agent, human2)
	exec(`INSERT INTO experience_feedback_event (workspace_id, feedback_id, kind, actor_type, actor_id, payload)
		SELECT $1, f.id, 'assignment', 'member', $2,
		       jsonb_build_object('action','set_handler','handler_type','member','handler_id',$3::text)
		FROM experience_feedback f WHERE f.title='restores-person'`, ws, human, human)
	// Re-applying the repair is idempotent and does not touch repaired rows.
	applyMigrationFile(t, ctx, tx, "941_feedback_member_handler.up.sql")

	var ok bool
	if err := tx.QueryRow(ctx, `
		SELECT bool_and(CASE f.title
			WHEN 'restores-person' THEN f.handler_type='member' AND f.handler_id=$1
			WHEN 'no-history' THEN f.handler_type IS NULL AND f.handler_id IS NULL
			WHEN 'keeps-person' THEN f.handler_type='member' AND f.handler_id=$2
			WHEN 'unassigned' THEN f.handler_type IS NULL AND f.handler_id IS NULL
			WHEN 'person-to-agent' THEN f.handler_type='member' AND f.handler_id=$2
		END)
		FROM experience_feedback f`, human, human2).Scan(&ok); err != nil || !ok {
		t.Fatalf("repaired handlers: ok=%v err=%v", ok, err)
	}

	// Live issue updates: an agent assignee leaves the person in place; a
	// member assignee follows the issue.
	exec("UPDATE issue SET assignee_id=$1, assignee_type='agent' WHERE label='to-agent'", agent)
	exec("UPDATE issue SET assignee_id=$1, assignee_type='member' WHERE label='becomes-member'", human)
	exec("UPDATE issue SET assignee_id=$1, assignee_type='member' WHERE label='keeping'", agent)
	if err := tx.QueryRow(ctx, `
		SELECT bool_and(CASE f.title
			WHEN 'person-to-agent' THEN f.handler_type='member' AND f.handler_id=$2
			WHEN 'becomes-member' THEN f.handler_type='member' AND f.handler_id=$1
			WHEN 'keeping' THEN f.handler_type='member' AND f.handler_id=$1
		END)
		FROM experience_feedback f`, human, human2).Scan(&ok); err != nil || !ok {
		t.Fatalf("live sync handlers: ok=%v err=%v", ok, err)
	}

}
