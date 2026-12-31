// Package welinklog reads workspace-scoped delivery history.
package welinklog

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/util"
)

type database interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

type Delivery struct {
	ID            string  `json:"id"`
	QueueID       string  `json:"queue_id"`
	Event         string  `json:"event"`
	RecipientID   string  `json:"recipient_id"`
	RecipientName string  `json:"recipient_name"`
	Status        string  `json:"status"`
	Code          string  `json:"code"`
	Message       *string `json:"message"`
	LastError     *string `json:"last_error"`
	Attempts      int     `json:"attempts"`
	Title         string  `json:"title"`
	Content       string  `json:"content"`
	NextAttemptAt *string `json:"next_attempt_at"`
	DeliveredAt   *string `json:"delivered_at"`
	Source        string  `json:"source"`
	AgentID       string  `json:"agent_id,omitempty"`
	AgentName     string  `json:"agent_name,omitempty"`
	TaskID        string  `json:"task_id,omitempty"`
	// UpstreamMode is the mode recorded for this delivery (mock or real);
	// empty means the row predates the persisted mode and is unknown.
	UpstreamMode string `json:"upstream_mode,omitempty"`
	CreatedAt    string `json:"created_at"`
	UpdatedAt    string `json:"updated_at"`
}

type filter struct {
	event, status, group string
	start, end, before   *time.Time
	id                   string
	limit                int
}
type counts struct {
	Sent    int `json:"sent"`
	Failed  int `json:"failed"`
	Queued  int `json:"queued"`
	Expired int `json:"expired"`
}
type page struct {
	Items []Delivery `json:"items"`
	Next  string     `json:"next"`
	Today counts     `json:"today"`
}

func rangeOf(a, b string) (*time.Time, *time.Time, bool) {
	start, e := time.Parse(time.RFC3339, a)
	end, e2 := time.Parse(time.RFC3339, b)
	return &start, &end, e == nil && e2 == nil && end.After(start) && end.Sub(start) <= 26*time.Hour
}

// ServePage runs after the config handler has checked workspace read access.
func ServePage(w http.ResponseWriter, r *http.Request, db database, ws string) bool {
	q := r.URL.Query()
	if !q.Has("log_size") {
		return false
	}
	size, err := strconv.Atoi(q.Get("log_size"))
	start, end, ok := rangeOf(q.Get("today"), q.Get("tomorrow"))
	if err != nil || size < 1 || size > 100 || !ok {
		http.Error(w, "invalid page", 400)
		return true
	}
	f := filter{event: q.Get("event"), status: q.Get("status"), group: q.Get("group"), id: "00000000-0000-0000-0000-000000000000", limit: size + 1}
	if q.Has("start") {
		f.start, f.end, ok = rangeOf(q.Get("start"), q.Get("end"))
		if !ok {
			http.Error(w, "invalid day", 400)
			return true
		}
	}
	if cursor := q.Get("cursor"); cursor != "" {
		stamp, id, _ := strings.Cut(cursor, "|")
		t, e := time.Parse(time.RFC3339Nano, stamp)
		if _, e2 := util.ParseUUID(id); e != nil || e2 != nil {
			http.Error(w, "invalid cursor", 400)
			return true
		}
		f.before = &t
		f.id = id
	}
	var out page
	out.Items, err = list(r.Context(), db, ws, f)
	if err != nil {
		http.Error(w, "cannot read deliveries", 500)
		return true
	}
	if len(out.Items) > size {
		out.Items = out.Items[:size]
		last := out.Items[size-1]
		out.Next = last.CreatedAt + "|" + last.ID
	}
	if !q.Has("export") {
		c := &out.Today
		err = db.QueryRow(r.Context(), `SELECT count(*) FILTER (WHERE status='sent'),count(*) FILTER (WHERE status='failed'),
 count(*) FILTER (WHERE status='pending'),count(*) FILTER (WHERE status='expired')
 FROM welink_push_queue WHERE workspace_id=$1 AND created_at >= $2 AND created_at < $3`, ws, start, end).Scan(&c.Sent, &c.Failed, &c.Queued, &c.Expired)
		if err != nil {
			http.Error(w, "cannot read counts", 500)
			return true
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
	return true
}

func Recent(ctx context.Context, db database, ws string) ([]Delivery, error) {
	return list(ctx, db, ws, filter{limit: 50, id: "00000000-0000-0000-0000-000000000000"})
}

func list(ctx context.Context, db database, workspaceID string, f filter) ([]Delivery, error) {
	rows, err := db.Query(ctx, `
		SELECT q.id::text, q.event, q.recipient_id, COALESCE(u.name, g.name, ''),
		       q.status, q.attempts, q.last_error,
		       COALESCE(l.code, ''), l.err_msg,
		       COALESCE(q.payload->>'title', ''), COALESCE(q.payload->>'content', ''),
		       q.next_attempt_at, l.delivered_at, q.created_at, q.updated_at,
		       COALESCE(q.source, 'policy'), COALESCE(q.agent_id::text, ''), COALESCE(a.name, ''), COALESCE(q.task_id::text, ''),
		       COALESCE(l.upstream_mode, q.upstream_mode, '')
		FROM welink_push_queue q
		LEFT JOIN "user" u ON u.id::text = q.recipient_id
		LEFT JOIN agent a ON a.id = q.agent_id
		LEFT JOIN welink_notify_group g
			ON g.workspace_id = q.workspace_id AND q.recipient_kind = 'group' AND g.group_id::text = q.recipient_id
		LEFT JOIN LATERAL (
			SELECT code, err_msg, delivered_at, upstream_mode
			FROM welink_delivery_log dl
			WHERE dl.queue_id = q.id
			ORDER BY dl.created_at DESC, dl.id DESC
			LIMIT 1
		) l ON true
		WHERE q.workspace_id = $1
    AND ($2::text = '' OR q.event = $2)
    AND ($3::text = '' OR q.status = $3)
    AND ($4::text = '' OR EXISTS (SELECT 1 FROM welink_notify_group gr
      WHERE gr.workspace_id=q.workspace_id AND gr.group_id::text=$4
        AND (gr.member_ids @> jsonb_build_array(q.recipient_id)
             OR (gr.webhook_url <> '' AND q.recipient_kind = 'group' AND q.recipient_id = gr.group_id::text))))
    AND ($5::timestamptz IS NULL OR q.created_at >= $5 AND q.created_at < $6)
    AND ($7::timestamptz IS NULL OR (q.created_at,q.id) < ($7,$8::uuid))
		ORDER BY q.created_at DESC, q.id DESC
		LIMIT $9`, workspaceID, f.event, f.status, f.group, f.start, f.end, f.before, f.id, f.limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	deliveries := []Delivery{}
	for rows.Next() {
		var item Delivery
		var nextAt, deliveredAt *time.Time
		var createdAt, updatedAt time.Time
		if err := rows.Scan(&item.ID, &item.Event, &item.RecipientID, &item.RecipientName,
			&item.Status, &item.Attempts, &item.LastError,
			&item.Code, &item.Message, &item.Title, &item.Content,
			&nextAt, &deliveredAt, &createdAt, &updatedAt,
			&item.Source, &item.AgentID, &item.AgentName, &item.TaskID, &item.UpstreamMode); err != nil {
			return nil, err
		}
		item.QueueID = item.ID
		if item.LastError != nil && item.Message == nil {
			item.Message = item.LastError
		}
		if nextAt != nil {
			s := nextAt.UTC().Format(time.RFC3339)
			item.NextAttemptAt = &s
		}
		if deliveredAt != nil {
			s := deliveredAt.UTC().Format(time.RFC3339)
			item.DeliveredAt = &s
		}
		item.CreatedAt = createdAt.UTC().Format(time.RFC3339Nano)
		item.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
		deliveries = append(deliveries, item)
	}
	return deliveries, rows.Err()
}
