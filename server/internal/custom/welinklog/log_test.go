package welinklog

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestPageValidation(t *testing.T) {
	for _, suffix := range []string{"log_size=0", "log_size=101", "log_size=20&cursor=invalid", "log_size=20&start=invalid"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/?today=2026-01-01T00:00:00Z&tomorrow=2026-01-02T00:00:00Z&"+suffix, nil)
		if !ServePage(w, r, nil, "ws") || w.Code != 400 {
			t.Fatal(suffix, w.Code)
		}
	}
}

func TestWorkspaceHistory(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires TEST_DATABASE_URL")
	}
	ctx := t.Context()
	db, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(ctx)
	_, err = db.Exec(ctx, `
 CREATE TEMP TABLE welink_push_queue(id uuid, workspace_id uuid, event text, recipient_id text, recipient_kind text DEFAULT 'dm', status text, attempts int, last_error text, payload jsonb, next_attempt_at timestamptz, created_at timestamptz, updated_at timestamptz, source text DEFAULT 'policy', agent_id uuid, task_id uuid);
 CREATE TEMP TABLE welink_notify_group(group_id uuid, workspace_id uuid, member_ids jsonb, webhook_url text DEFAULT '');
 CREATE TEMP TABLE "user"(id uuid,name text);
 CREATE TEMP TABLE agent(id uuid,name text);
 CREATE TEMP TABLE welink_delivery_log(id uuid,queue_id uuid,code text,err_msg text,delivered_at timestamptz,created_at timestamptz);
 INSERT INTO welink_push_queue SELECT gen_random_uuid(), '11111111-1111-4111-8111-111111111111','ops_alert','u',CASE WHEN i=1 THEN 'pending' ELSE 'sent' END,0,NULL,'{"content":"full"}',NULL,'2026-01-01 12:00:00.123456Z',now() FROM generate_series(1,54) i;
 UPDATE welink_push_queue SET workspace_id=gen_random_uuid() WHERE id=(SELECT id FROM welink_push_queue WHERE status='sent' LIMIT 1);
 INSERT INTO welink_notify_group (group_id, workspace_id, member_ids) VALUES('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','["u"]');`)
	if err != nil {
		t.Fatal(err)
	}
	const ws = "11111111-1111-4111-8111-111111111111"
	get := func(extra string) page {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/?log_size=20&today=2026-01-01T00:00:00Z&tomorrow=2026-01-02T00:00:00Z"+extra, nil)
		ServePage(w, r, db, ws)
		var p page
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(w.Body.String(), err)
		}
		return p
	}
	seen := map[string]bool{}
	cursor := ""
	for _, n := range []int{20, 20, 13} {
		p := get("&cursor=" + url.QueryEscape(cursor))
		if len(p.Items) != n || p.Today.Sent != 52 || p.Today.Queued != 1 {
			t.Fatal(len(p.Items), p.Today)
		}
		for _, item := range p.Items {
			if seen[item.ID] || item.Content != "full" {
				t.Fatal(item)
			}
			seen[item.ID] = true
		}
		cursor = p.Next
	}
	if cursor != "" {
		t.Fatal(cursor)
	}
	p := get("&group=22222222-2222-4222-8222-222222222222&status=pending&event=ops_alert&start=2026-01-01T00:00:00Z&end=2026-01-02T00:00:00Z")
	if len(p.Items) != 1 || p.Today.Sent != 52 {
		t.Fatal(p)
	}
}
