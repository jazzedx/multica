package migrations

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestFeedbackHubMigrationSkipsOrphanedSources(t *testing.T) {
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
	// Shadow every table touched by the migration, including its ALTER TABLE.
	if _, err := conn.Exec(ctx, `
        CREATE TEMP TABLE workspace (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text);
        CREATE TEMP TABLE experience_feedback (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid,
            type_key text, number int, created_at timestamptz DEFAULT now()
        );
        CREATE TEMP TABLE experience_feedback_counter (
            workspace_id uuid, type_key text, counter int, PRIMARY KEY (workspace_id, type_key)
        );
        CREATE TEMP TABLE experience_feedback_event (feedback_id uuid, workspace_id uuid);
        CREATE TEMP TABLE experience_feedback_comment (feedback_id uuid, workspace_id uuid);
        INSERT INTO workspace (slug) VALUES ('vertex-ai'), ('source');
        INSERT INTO experience_feedback (workspace_id, type_key, number)
            VALUES (gen_random_uuid(), 'problem', 45);
        INSERT INTO experience_feedback (workspace_id, type_key, number)
            SELECT id, 'problem', 7 FROM workspace WHERE slug = 'source';
        INSERT INTO experience_feedback_event SELECT id, workspace_id FROM experience_feedback;
        INSERT INTO experience_feedback_comment SELECT * FROM experience_feedback_event;
    `); err != nil {
		t.Fatal(err)
	}
	applyMigrationFile(t, ctx, conn, "90891_experience_feedback_hub.up.sql")
	var moved, skipped, consistent, counter int
	if err := conn.QueryRow(ctx, `
        SELECT count(*) FILTER (WHERE h.slug = 'vertex-ai' AND s.slug = 'source' AND f.number = 1),
               count(*) FILTER (WHERE f.workspace_id = f.source_workspace_id AND s.id IS NULL AND f.number = 45),
               count(*) FILTER (WHERE e.workspace_id = f.workspace_id AND c.workspace_id = f.workspace_id),
               (SELECT counter FROM experience_feedback_counter WHERE type_key = 'problem')
        FROM experience_feedback f
        LEFT JOIN workspace h ON h.id = f.workspace_id
        LEFT JOIN workspace s ON s.id = f.source_workspace_id
        LEFT JOIN experience_feedback_event e ON e.feedback_id = f.id
        LEFT JOIN experience_feedback_comment c ON c.feedback_id = f.id
    `).Scan(&moved, &skipped, &consistent, &counter); err != nil {
		t.Fatal(err)
	}
	if moved != 1 || skipped != 1 || consistent != 2 || counter != 1 {
		t.Fatalf("moved=%d skipped=%d consistent=%d counter=%d", moved, skipped, consistent, counter)
	}
}
