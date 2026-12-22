package migrations

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestFeedbackLinkRepair(t *testing.T) {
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
	// Recreate the original trigger and its row type in an isolated schema.
	schema := pgx.Identifier{"feedback_link_repair_" + uuid.NewString()}.Sanitize()
	exec("CREATE SCHEMA " + schema)
	exec("SET LOCAL search_path = " + schema)
	exec(`
		CREATE TABLE workspace (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text);
		CREATE TABLE issue (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, project_id uuid,
			status text DEFAULT 'done', assignee_type text, assignee_id uuid, label text);
		CREATE TABLE project (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, visibility text);
		CREATE TABLE issue_status (workspace_id uuid, key text, category text);
		INSERT INTO workspace (slug) VALUES ('vertex-ai'), ('source');
		INSERT INTO project (workspace_id,visibility) SELECT id,'private' FROM workspace WHERE slug='vertex-ai';
		INSERT INTO issue (workspace_id,project_id,assignee_type,assignee_id,label)
		SELECT workspace_id, id,'member',gen_random_uuid(),'private' FROM project;
		INSERT INTO issue (workspace_id,assignee_type,assignee_id,label)
		SELECT id, who, gen_random_uuid(), who FROM workspace CROSS JOIN (VALUES ('agent'),('member')) v(who)
		WHERE slug='vertex-ai';
		INSERT INTO issue (workspace_id,assignee_type,assignee_id,label)
		SELECT id,'agent',gen_random_uuid(),tag FROM workspace CROSS JOIN (VALUES ('source1'),('source2')) v(tag)
		WHERE slug='source';
	`)
	applyMigrationFile(t, ctx, tx, "90878_experience_feedback.up.sql")
	applyMigrationFile(t, ctx, tx, "90886_feedback_additional_issues.up.sql")
	exec(`
		INSERT INTO experience_feedback
			(workspace_id, type_key, number, title, scene_key, reporter_user_id, status,
			 handler_type, handler_id, linked_issue_id, additional_issue_ids)
		SELECT i.workspace_id, 'problem', n, title, 'test', gen_random_uuid(), status_key,
			'member', CASE WHEN title='correct' THEN i.assignee_id ELSE gen_random_uuid() END, i.id,
			ARRAY(SELECT x.id FROM unnest(others) WITH ORDINALITY links(label,pos)
				  JOIN issue x ON x.label=links.label ORDER BY pos)
		FROM (VALUES
			(1,'closed','agent','closed','{}'::text[]),
			(2,'accepted','member','accepted','{}'),
			(3,'correct','member','pending','{}'),
			(4,'hidden','private','accepted','{}'),
			(5,'imported','source1','in_progress','{source2}'),
			(6,'mixed','source1','accepted','{agent,source2,member}'),
			(7,'terminal','source1','closed','{}')
		) cases(n,title,primary_label,status_key,others)
		JOIN issue i ON i.label=primary_label;
		INSERT INTO experience_feedback_counter (workspace_id, type_key, counter)
		SELECT workspace_id, type_key, max(number) FROM experience_feedback GROUP BY 1,2;
	`)
	applyMigrationFile(t, ctx, tx, "90887_feedback_issue_sync.up.sql")
	applyMigrationFile(t, ctx, tx, "90891_experience_feedback_hub.up.sql")
	applyMigrationFile(t, ctx, tx, "90893_feedback_link_repair.up.sql")
	applyMigrationFile(t, ctx, tx, "90893_feedback_link_repair.up.sql")

	// Closed feedback stays closed and a completed primary cannot advance an
	// accepted item during repair. Private assignees never enter the hub.
	var good, events int
	err = tx.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE CASE f.title
			WHEN 'closed' THEN f.status='closed' AND f.handler_type='agent' AND f.handler_id=i.assignee_id
			WHEN 'accepted' THEN f.status='accepted' AND f.handler_type='member' AND f.handler_id=i.assignee_id
			WHEN 'correct' THEN f.status='pending' AND ev.id IS NULL
			WHEN 'hidden' THEN f.status='accepted' AND f.handler_id IS NULL AND i.label='private'
			WHEN 'imported' THEN f.status='in_progress' AND f.handler_id IS NULL AND f.linked_issue_id IS NULL
				AND cardinality(f.additional_issue_ids)=0 AND ev.payload->'source_issue_ids'=(
					SELECT jsonb_agg(id ORDER BY label) FROM issue WHERE label IN ('source1','source2'))
			WHEN 'mixed' THEN f.status='accepted' AND f.handler_type='agent' AND f.handler_id=i.assignee_id
				AND i.label='agent' AND f.additional_issue_ids=ARRAY(SELECT id FROM issue WHERE label='member')
				AND jsonb_array_length(ev.payload->'source_issue_ids')=2
			WHEN 'terminal' THEN f.status='closed' AND f.handler_id IS NULL AND f.linked_issue_id IS NULL
			END), count(ev.id)
		FROM experience_feedback f
		LEFT JOIN issue i ON i.id=f.linked_issue_id
		LEFT JOIN experience_feedback_event ev ON ev.feedback_id=f.id AND ev.workspace_id=f.workspace_id
		WHERE f.workspace_id=(SELECT id FROM workspace WHERE slug='vertex-ai')
	`).Scan(&good, &events)
	if err != nil || good != 7 || events != 6 {
		t.Fatalf("verified=%d audit events=%d err=%v", good, events, err)
	}
}
