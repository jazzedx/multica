package service

import (
	"bytes"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/dispatch"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A caller that supplies no ResolveSharedLeader gets the author's agent only
// for the author. For anybody else the decline names the caller's omission
// instead of handing over an agent the enqueue then refuses.
func TestWillEnqueueRunNamesAnUnresolvedSharedLeader(t *testing.T) {
	ctx := t.Context()
	pool := newResolveOriginatorPool(t)
	q := db.New(pool)
	base := testutil.New(pool, "", "")
	suffix := time.Now().UnixNano()
	author := base.User(t, "author", fmt.Sprintf("leader-author-%d@example.com", suffix))
	member := base.User(t, "member", fmt.Sprintf("leader-member-%d@example.com", suffix))
	workspaceID := base.Workspace(t, "unresolved leader", fmt.Sprintf("unresolved-leader-%d", suffix))
	f := testutil.New(pool, workspaceID, author)
	f.Member(t, workspaceID, author, "owner")
	f.Member(t, workspaceID, member, "member")
	if err := q.SeedIssueStatusEntries(ctx, util.MustParseUUID(workspaceID)); err != nil {
		t.Fatal(err)
	}
	leader := f.Agent(t, "Lead", f.Runtime(t, "Author computer"), testutil.Cols{"permission_mode": "public_to", "share_definition": true})
	squad := f.Squad(t, "Delivery", leader)
	svc := &IssueService{Queries: q, TaskService: NewTaskService(q, pool, nil, events.New())}

	for _, tc := range []struct {
		name, creator string
		probe         IssueTriggerProbe
		wantRun       bool
		want          dispatch.ReasonCode
		wantWarning   bool
	}{
		{name: "the author's own issue", creator: author, wantRun: true},
		{name: "a member's issue", creator: member, want: dispatch.ReasonSharedLeaderUnresolved, wantWarning: true},
		{name: "a resolver that refuses", creator: member, want: dispatch.ReasonSharedAgentSetupRequired,
			probe: IssueTriggerProbe{ResolveSharedLeader: func(db.Agent) (db.Agent, dispatch.ReasonCode) {
				return db.Agent{}, dispatch.ReasonSharedAgentSetupRequired
			}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			issue, err := q.GetIssue(ctx, util.MustParseUUID(f.Issue(t, tc.name, testutil.Cols{
				"creator_id": tc.creator, "status": "todo", "assignee_type": "squad", "assignee_id": squad,
			})))
			if err != nil {
				t.Fatal(err)
			}
			var log bytes.Buffer
			previous := slog.Default()
			slog.SetDefault(slog.New(slog.NewJSONHandler(&log, nil)))
			trigger, run := svc.WillEnqueueRun(ctx, IssueTriggerInput{Issue: issue, PrevStatus: issue.Status, AssigneeChanged: true}, tc.probe)
			slog.SetDefault(previous)
			if run != tc.wantRun || trigger.DeclineReason != tc.want {
				t.Fatalf("run=%v reason=%q, want %v %q", run, trigger.DeclineReason, tc.wantRun, tc.want)
			}
			if warned := strings.Contains(log.String(), `"person_id":"`+member+`"`); warned != tc.wantWarning {
				t.Fatalf("warning logged = %v, want %v: %s", warned, tc.wantWarning, log.String())
			}
		})
	}
}
