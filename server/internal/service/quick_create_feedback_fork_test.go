package service

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestQuickCreateLinksHandoverFeedback(t *testing.T) {
	for _, scenario := range []string{"linked", "already linked", "pending", "additional kept", "missing feedback"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			pool := newResolveOriginatorPool(t)
			ws, user, agent, _ := seedAttributionFixture(t, pool)
			q := db.New(pool)
			bus := events.New()
			tasks := NewTaskService(q, pool, nil, bus)
			issues := NewIssueService(q, pool, bus, nil, tasks)

			status := "accepted"
			linked := pgtype.UUID{}
			if scenario == "pending" {
				status = "pending"
			}
			if scenario == "already linked" {
				if err := pool.QueryRow(ctx, `
					INSERT INTO issue (workspace_id, title, creator_type, creator_id, priority, number)
					VALUES ($1, 'existing link', 'member', $2, 'medium',
					        (SELECT COALESCE(MAX(number), 0) + 1 FROM issue WHERE workspace_id = $1)) RETURNING id`, ws, user).Scan(&linked); err != nil {
					t.Fatal(err)
				}
			}
			additional := []string{}
			var additionalIssue pgtype.UUID
			if scenario == "additional kept" {
				if err := pool.QueryRow(ctx, `
					INSERT INTO issue (workspace_id, title, creator_type, creator_id, priority, number)
					VALUES ($1, 'secondary link', 'member', $2, 'medium',
					        (SELECT COALESCE(MAX(number), 0) + 1 FROM issue WHERE workspace_id = $1)) RETURNING id`, ws, user).Scan(&additionalIssue); err != nil {
					t.Fatal(err)
				}
				additional = []string{util.UUIDToString(additionalIssue)}
			}
			var feedbackID pgtype.UUID
			if scenario != "missing feedback" {
				if err := pool.QueryRow(ctx, `
					INSERT INTO experience_feedback (workspace_id, type_key, number, title, body, scene_key, status,
						reporter_user_id, linked_issue_id, additional_issue_ids, source_workspace_id)
					VALUES ($1, 'problem',
					        (SELECT COALESCE(MAX(number), 0) + 1 FROM experience_feedback WHERE workspace_id = $1 AND type_key = 'problem'),
					        'Handover feedback', 'body', 'feedback.hub', $2, $3, $4, $5::uuid[], $1)
					RETURNING id`, ws, status, user, linked, additional).Scan(&feedbackID); err != nil {
					t.Fatal(err)
				}
			}
			feedbackRef := util.UUIDToString(feedbackID)
			if scenario == "missing feedback" {
				feedbackRef = "019ec09d-6222-722b-bdfa-427b105d80be"
			}

			payload, err := json.Marshal(QuickCreateContext{
				Type: QuickCreateContextType, RequesterID: user, WorkspaceID: ws,
				Prompt: "create", FeedbackID: feedbackRef,
			})
			if err != nil {
				t.Fatal(err)
			}
			var taskID pgtype.UUID
			if err := pool.QueryRow(ctx, `
				INSERT INTO agent_task_queue (agent_id, runtime_id, status, attempt, max_attempts, context, originator_user_id, accountable_user_id)
				SELECT id, runtime_id, 'running', 1, 3, $2, $3, $3 FROM agent WHERE id = $1 RETURNING id
			`, agent, payload, user).Scan(&taskID); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				c := context.Background()
				_, _ = pool.Exec(c, "DELETE FROM inbox_item WHERE workspace_id = $1", ws)
				_, _ = pool.Exec(c, "DELETE FROM experience_feedback_event WHERE workspace_id = $1", ws)
				_, _ = pool.Exec(c, "DELETE FROM experience_feedback WHERE workspace_id = $1", ws)
				_, _ = pool.Exec(c, "DELETE FROM agent_task_queue WHERE agent_id = $1", agent)
				_, _ = pool.Exec(c, "DELETE FROM issue WHERE workspace_id = $1", ws)
			})

			feedbackEvents := 0
			bus.Subscribe(protocol.EventFeedbackChanged, func(e events.Event) {
				if e.WorkspaceID == ws {
					feedbackEvents++
				}
			})
			params := IssueCreateParams{
				WorkspaceID: util.MustParseUUID(ws), CreatorID: util.MustParseUUID(agent),
				CreatorType: "agent", OriginType: pgtype.Text{String: QuickCreateContextType, Valid: true}, OriginID: taskID,
				Title: "Created from handover", Status: "todo", Priority: "medium",
			}
			res, err := issues.Create(ctx, params, IssueCreateOpts{})
			if err != nil {
				t.Fatal(err)
			}

			wantLinked := scenario == "linked" || scenario == "additional kept"
			if scenario == "missing feedback" {
				var n int
				if err := pool.QueryRow(ctx, "SELECT count(*) FROM experience_feedback_event WHERE workspace_id = $1", ws).Scan(&n); err != nil {
					t.Fatal(err)
				}
				if n != 0 || feedbackEvents != 0 {
					t.Fatalf("events=%d bus=%d, want none", n, feedbackEvents)
				}
				return
			}
			row, err := q.GetExperienceFeedbackByID(ctx, db.GetExperienceFeedbackByIDParams{
				WorkspaceID: util.MustParseUUID(ws), ID: feedbackID,
			})
			if err != nil {
				t.Fatal(err)
			}
			var eventsRows []db.ExperienceFeedbackEvent
			eventsRows, err = q.ListExperienceFeedbackEvents(ctx, db.ListExperienceFeedbackEventsParams{
				WorkspaceID: util.MustParseUUID(ws), FeedbackID: feedbackID,
			})
			if err != nil {
				t.Fatal(err)
			}
			if wantLinked {
				if row.LinkedIssueID != res.Issue.ID {
					t.Fatalf("linked_issue_id=%v, want %v", row.LinkedIssueID, res.Issue.ID)
				}
				if scenario == "additional kept" {
					if len(row.AdditionalIssueIds) != 1 || row.AdditionalIssueIds[0] != additionalIssue {
						t.Fatalf("additional_issue_ids=%v, want [%v]", row.AdditionalIssueIds, additionalIssue)
					}
				}
				if len(eventsRows) != 1 || eventsRows[0].Kind != "status_change" || eventsRows[0].ActorType != "member" ||
					eventsRows[0].ActorID != util.MustParseUUID(user) {
					t.Fatalf("unexpected events: %+v", eventsRows)
				}
				var payloadMap map[string]any
				if err := json.Unmarshal(eventsRows[0].Payload, &payloadMap); err != nil {
					t.Fatal(err)
				}
				if payloadMap["action"] != "link_issue" || payloadMap["issue_id"] != util.UUIDToString(res.Issue.ID) {
					t.Fatalf("payload=%v", payloadMap)
				}
				if feedbackEvents != 1 {
					t.Fatalf("feedback changed events=%d, want 1", feedbackEvents)
				}
				return
			}
			if row.LinkedIssueID != linked {
				t.Fatalf("linked_issue_id changed to %v, want %v", row.LinkedIssueID, linked)
			}
			if len(eventsRows) != 0 || feedbackEvents != 0 {
				t.Fatalf("events=%d bus=%d, want none", len(eventsRows), feedbackEvents)
			}
		})
	}
}
