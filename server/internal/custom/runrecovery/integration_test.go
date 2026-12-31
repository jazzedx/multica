package runrecovery_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/custom/processproof"
	"github.com/multica-ai/multica/server/internal/custom/runrecovery"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

func uid(s string) pgtype.UUID {
	v, err := util.ParseUUID(s)
	if err != nil {
		panic(err)
	}
	return v
}

type fixture struct {
	*testutil.Fixture
	q              *db.Queries
	tasks          *service.TaskService
	issue          db.Issue
	agent, runtime string
}

func setup(t *testing.T) fixture {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL not set")
	}
	pool, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	var slug string
	if err = pool.QueryRow(t.Context(), "SELECT gen_random_uuid()::text").Scan(&slug); err != nil {
		t.Fatal(err)
	}
	f := testutil.New(pool, "", "")
	f.UserID = f.User(t, "dispatch owner", slug+"@multica.test")
	f.WorkspaceID = f.Workspace(t, "dispatch", slug)
	f.Member(t, f.WorkspaceID, f.UserID, "owner")
	q := db.New(pool)
	if err = q.SeedIssueStatusEntries(t.Context(), uid(f.WorkspaceID)); err != nil {
		t.Fatal(err)
	}
	rt := f.Runtime(t, "dispatch", testutil.Cols{"provider": "codex"})
	a := f.Agent(t, "dispatcher", rt, testutil.Cols{"model": "test-model"})
	issueID := f.Issue(t, "dispatch", testutil.Cols{"assignee_type": "agent", "assignee_id": a})
	issue, err := q.GetIssue(t.Context(), uid(issueID))
	if err != nil {
		t.Fatal(err)
	}
	f.Cleanup(t, "DELETE FROM issue_wakeup WHERE issue_id=$1", issueID)
	f.Cleanup(t, "DELETE FROM issue_wakeup_receipt WHERE wakeup_id IN (SELECT id FROM issue_wakeup WHERE issue_id=$1)", issueID)
	f.Cleanup(t, "DELETE FROM run_dispatch_receipt WHERE issue_id=$1", issueID)
	f.Cleanup(t, testutil.DeleteTasksWhere("issue_id=$1"), issueID)
	return fixture{f, q, &service.TaskService{Queries: q, TxStarter: pool, Bus: events.New()}, issue, a, rt}
}

func TestDispatchReplayDoesNotCancelOrRequeue(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	source := uid(f.Task(t, f.agent, testutil.Cols{"runtime_id": f.runtime, "issue_id": f.issue.ID, "status": "completed", "session_id": "private-session", "work_dir": "/synthetic/private-directory", "originator_user_id": f.UserID, "accountable_user_id": f.UserID}))
	invoke := func(key string, fresh, allow bool) (*db.AgentTaskQueue, error) {
		return f.tasks.RerunIssue(runrecovery.WithRerun(ctx, key, fresh), f.issue.ID, source, pgtype.UUID{}, uid(f.UserID), fresh, func(db.Agent) bool { return allow })
	}
	key := "single-request"
	var group sync.WaitGroup
	type outcome struct {
		task *db.AgentTaskQueue
		err  error
	}
	calls := make(chan outcome, 5)
	for range 5 {
		group.Go(func() { task, err := invoke(key, false, true); calls <- outcome{task, err} })
	}
	group.Wait()
	close(calls)
	var actual pgtype.UUID
	for result := range calls {
		if result.err != nil {
			t.Fatal(result.err)
		}
		if actual.Valid && result.task.ID != actual {
			t.Fatal("created two successors")
		}
		actual = result.task.ID
	}
	if n := f.Count(t, "SELECT count(*) FROM agent_task_queue WHERE rerun_of_task_id=$1", source); n != 1 {
		t.Fatalf("reruns=%d", n)
	}
	if _, err := invoke(key, true, true); !errors.Is(err, runrecovery.ErrConflict) {
		t.Fatalf("mismatched request: %v", err)
	}
	if _, err := invoke(key, false, false); !errors.Is(err, service.ErrRerunInvokeNotAllowed) {
		t.Fatalf("revoked permission replay: %v", err)
	}
	for _, ref := range []pgtype.UUID{source, actual, {}} {
		rows, err := runrecovery.Receipts(ctx, f.Pool, f.issue, ref, key, f.UserID)
		if err != nil {
			t.Fatal(err)
		}
		var found bool
		for _, r := range rows {
			if r.RequestID == runrecovery.RequestID(key) && r.ActualRunID == util.UUIDToString(actual) {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing receipt by %v: %+v", ref, rows)
		}
		body, _ := json.Marshal(rows)
		if strings.Contains(string(body), "private-") || strings.Contains(string(body), key) {
			t.Fatal("raw session or path disclosed")
		}
	}
	other := f.issue
	other.WorkspaceID = actual
	if rows, err := runrecovery.Receipts(ctx, f.Pool, other, pgtype.UUID{}, key, f.UserID); err != nil || len(rows) != 0 {
		t.Fatalf("cross-workspace query: %v %v", rows, err)
	}
	f.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", actual)
	retry, err := invoke(key, false, true)
	if err != nil || retry.ID != actual {
		t.Fatalf("replayed after completion: %v %v", retry, err)
	}
}

func TestDispatchTimerTerminalAndRetransmitShareOnePlan(t *testing.T) {
	f := setup(t)
	sourceAgent := f.Agent(t, "source", f.runtime)
	source := f.Task(t, sourceAgent, testutil.Cols{"runtime_id": f.runtime, "issue_id": f.issue.ID, "status": "running"})
	plan := "a6f5d556-52db-4528-b07a-651238c76930"
	ctx := runrecovery.WithPlan(t.Context(), http.Header{"Dispatch-Intent": []string{plan}})
	wakes := service.IssueWakeupService{Tasks: f.tasks}
	save := func(in service.WakeupInput) db.IssueWakeup {
		in.AgentID = f.agent
		in.Instruction = "Inspect the authorized artifact"
		row, err := wakes.Create(ctx, f.issue.ID, uid(f.UserID), uid(source), in)
		if err != nil {
			t.Fatal(err)
		}
		return row
	}
	timer := save(service.WakeupInput{Kind: "at", AfterSeconds: 10})
	callback := save(service.WakeupInput{Kind: "event", EventTypes: []string{"task.completed"}, FilterTaskID: source})
	f.Exec(t, "UPDATE issue_wakeup SET next_fire_at=now()-interval '1 second' WHERE id=$1", timer.ID)
	f.Exec(t, "UPDATE agent_task_queue SET status='completed',completed_at=now() WHERE id=$1", source)
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(func() { _ = wakes.TickWorkspaces(t.Context(), f.issue.WorkspaceID) })
		wg.Go(func() {
			_ = wakes.TriggerIdempotent(t.Context(), f.issue.ID, callback.ID, uid(f.UserID), "network-attempt")
		})
	}
	wg.Wait()
	if err := wakes.TickWorkspaces(t.Context(), f.issue.WorkspaceID); err != nil {
		t.Fatal(err)
	}
	rows, err := runrecovery.Receipts(ctx, f.Pool, f.issue, pgtype.UUID{}, plan, f.UserID)
	if err != nil || len(rows) != 1 || rows[0].ActualRunID == "" {
		t.Fatalf("lookup: %+v %v", rows, err)
	}
	f.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", rows[0].ActualRunID)
	if err = wakes.TriggerIdempotent(ctx, f.issue.ID, callback.ID, uid(f.UserID), "network-attempt"); err != nil {
		t.Fatal(err)
	}
	if err = wakes.TickWorkspaces(ctx, f.issue.WorkspaceID); err != nil {
		t.Fatal(err)
	}
	if n := f.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2", f.issue.ID, f.agent); n != 1 {
		t.Fatalf("got %d successors", n)
	}
	if _, err = wakes.Create(ctx, f.issue.ID, uid(f.UserID), uid(source), service.WakeupInput{AgentID: f.agent, Kind: "at", AfterSeconds: 10, Instruction: "A different purpose"}); !errors.Is(err, runrecovery.ErrConflict) {
		t.Fatalf("mismatched plan: %v", err)
	}
}

func TestObservedProcessRecoveryPreservesRunningAndUnknown(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	start := time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond)
	taskID := f.Task(t, f.agent, testutil.Cols{"runtime_id": f.runtime, "issue_id": f.issue.ID, "status": "running", "dispatched_at": start, "started_at": start, "max_attempts": 3})
	observation := processproof.Observation{TaskID: taskID, Generation: start, State: processproof.Running, Instance: strings.Repeat("1", 64), ObservedAt: time.Now().UTC()}
	recoverRun := func(report processproof.Report, want string) {
		t.Helper()
		rows, err := f.tasks.RecoverOrphanedTasksForRuntime(processproof.WithReport(ctx, report), uid(f.runtime))
		if err != nil {
			t.Fatal(err)
		}
		if len(rows) != 0 && want != "exited" {
			t.Fatalf("premature settlement: %+v", rows)
		}
		for _, row := range rows {
			if !runrecovery.UnverifiedEffects(row, "runtime_recovery") {
				t.Fatal("exit did not fence external replay")
			}
			if retry, err := f.tasks.MaybeRetryFailedTask(ctx, row); err != nil || retry != nil {
				t.Fatal("unknown external effects replayed")
			}
		}
		var state, status string
		f.QueryRow(t, "SELECT outcome->'diagnostics'->>'process_state',status FROM agent_task_queue WHERE id=$1", taskID).Scan(&state, &status)
		if state != want || (want == "exited") != (status == "failed") {
			t.Fatalf("received state %s status %s want %s", state, status, want)
		}
	}
	recoverRun(processproof.Report{}, processproof.Unknown)
	send := func(o processproof.Observation, want string) {
		recoverRun(processproof.Report{Version: processproof.Version, Observations: []processproof.Observation{o}}, want)
	}
	send(observation, processproof.Running)
	stale := observation
	stale.State = processproof.Exited
	stale.Generation = stale.Generation.Add(-time.Second)
	send(stale, processproof.Running)
	stale = observation
	stale.State = processproof.Exited
	stale.Instance = strings.Repeat("2", 64)
	stale.ObservedAt = stale.ObservedAt.Add(time.Second)
	send(stale, processproof.Running)
	observation.State = processproof.Exited
	observation.ObservedAt = observation.ObservedAt.Add(2 * time.Second)
	send(observation, processproof.Exited)
	send(observation, processproof.Exited)
}

func TestQuotaScopeRequiresAdministratorAndProviderProof(t *testing.T) {
	f := setup(t)
	other := f.Runtime(t, "same billing", testutil.Cols{"provider": "codex"})
	second := f.Agent(t, "other", other, testutil.Cols{"model": "test-model"})
	agent, err := f.q.GetAgent(t.Context(), uid(second))
	if err != nil {
		t.Fatal(err)
	}
	failed := f.Task(t, f.agent, testutil.Cols{"runtime_id": f.runtime, "issue_id": f.issue.ID, "status": "failed", "completed_at": testutil.Raw("now()"), "failure_reason": taskfailure.ReasonAgentProviderQuotaLimit.String()})
	f.Exec(t, "INSERT INTO task_usage(task_id,provider,model,input_tokens,output_tokens) VALUES($1,'codex','test-model',0,0)", failed)
	f.Cleanup(t, "DELETE FROM task_usage WHERE task_id=$1", failed)
	assert := func(ctx context.Context, want bool) {
		if got, e := runrecovery.QuotaBlocked(ctx, f.q, agent); e != nil || got != want {
			t.Fatalf("blocked=%v err=%v want=%v", got, e, want)
		}
	}
	t.Setenv("MULTICA_DISPATCH_QUOTA_SCOPES", "")
	assert(t.Context(), false)
	raw, _ := json.Marshal([]runrecovery.QuotaScope{{Workspace: f.WorkspaceID, ScopeID: "test-scope", Provider: "codex", Model: "test-model", Runtimes: []string{f.runtime, other}, VerifiedAt: time.Now().Add(-time.Hour)}})
	t.Setenv("MULTICA_DISPATCH_QUOTA_SCOPES", string(raw))
	assert(t.Context(), true)
	agent.Model.String = "other-model"
	assert(t.Context(), false)
	agent.Model.String = "test-model"
	f.Exec(t, `INSERT INTO runtime_rate_limit(runtime_id,workspace_id,snapshot,observed_at) VALUES ($1,$2,'{"status":"allowed"}',now()+interval '1 second')`, other, f.WorkspaceID)
	f.Cleanup(t, "DELETE FROM runtime_rate_limit WHERE runtime_id=$1", other)
	assert(t.Context(), false)
}

func TestResumeGuardDeniesChangedRoleIdentityAndRevokedGrants(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	agent, err := f.q.GetAgent(ctx, uid(f.agent))
	if err != nil {
		t.Fatal(err)
	}
	original := uid(f.Task(t, f.agent, testutil.Cols{"issue_id": f.issue.ID, "runtime_id": f.runtime, "status": "completed", "session_id": "s", "work_dir": "/private",
		"originator_user_id": f.UserID, "accountable_user_id": f.UserID}))
	next := uid(f.Task(t, f.agent, testutil.Cols{"issue_id": f.issue.ID, "runtime_id": f.runtime, "status": "dispatched", "originator_user_id": f.UserID, "accountable_user_id": f.UserID}))
	task, err := f.q.GetAgentTask(ctx, next)
	if err != nil {
		t.Fatal(err)
	}
	guard := func(t *testing.T, candidate db.AgentTaskQueue, allow bool, reason string) []byte {
		t.Helper()
		snap := []byte(`{"version":1}`)
		session, dir, drop := "s", "/private", ""
		unavailable := false
		if e := runrecovery.GuardClaim(ctx, f.q, candidate, agent, original, &snap, &session, &dir, &drop, &unavailable,
			func(context.Context, *db.Queries, db.Agent, pgtype.UUID, pgtype.UUID) bool { return allow }); e != nil {
			t.Fatal(e)
		}
		if drop != reason || reason != "" && (session != "" || dir != "" || !unavailable) {
			t.Fatalf("reason=%s session=%q directory=%q", drop, session, dir)
		}
		if strings.Contains(string(snap), "/private") {
			t.Fatal("stored a directory in a public reference")
		}
		return snap
	}
	claim := guard(t, task, true, "")
	if err = runrecovery.CheckGuard(ctx, f.q, task, claim, service.CanMemberInvokeAgent); err != nil {
		t.Fatal(err)
	}
	changed := task
	changed.WorkflowStep = pgtype.Text{String: "independent_review", Valid: true}
	guard(t, changed, true, "role_changed")
	changed = task
	changed.OriginatorUserID = original
	guard(t, changed, true, "identity_changed")
	guard(t, task, false, "permission_changed")
	f.Exec(t, "UPDATE agent SET model='changed' WHERE id=$1", f.agent)
	if err = runrecovery.CheckGuard(ctx, f.q, task, claim, service.CanMemberInvokeAgent); err == nil {
		t.Fatal("changed model passed the launch fence")
	}
}

func TestLegacyRunsDoNotProveAbsenceOfEffects(t *testing.T) {
	for _, snapshot := range []string{"", "{}", `{"resume_guard":{"config":"initialized"}}`} {
		run := db.AgentTaskQueue{StartedAt: pgtype.Timestamptz{Valid: true}, IssueSnapshot: []byte(snapshot)}
		for _, reason := range []string{"timeout", "runtime_recovery", "runtime_offline"} {
			if !runrecovery.UnverifiedEffects(run, reason) {
				t.Fatalf("started run may replay on %s", reason)
			}
			prestart := run
			prestart.StartedAt.Valid = false
			if runrecovery.UnverifiedEffects(prestart, reason) {
				t.Fatalf("never launched on %s", reason)
			}
		}
		if runrecovery.RetrySafe(run, "agent_error.provider_network", false) || !runrecovery.RetrySafe(run, "agent_error.provider_network", true) {
			t.Fatal("provider retries need proof no tool was started")
		}
	}
}

func TestQuotaReplacementNeedsReviewedIndependentGrantUntilStart(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	src := uid(f.Task(t, f.agent, testutil.Cols{"runtime_id": f.runtime, "issue_id": f.issue.ID, "originator_user_id": f.UserID,
		"accountable_user_id": f.UserID, "status": "failed", "completed_at": testutil.Raw("now()"), "failure_reason": taskfailure.ReasonAgentProviderQuotaLimit.String()}))
	guard := func(run pgtype.UUID) ([]byte, error) {
		task, err := f.q.GetAgentTask(ctx, run)
		if err != nil {
			return nil, err
		}
		a, err := f.q.GetAgent(ctx, task.AgentID)
		if err != nil {
			return nil, err
		}
		data := []byte("{}")
		var session, workdir, reason string
		var unavailable bool
		err = runrecovery.GuardClaim(ctx, f.q, task, a, pgtype.UUID{}, &data, &session, &workdir, &reason, &unavailable, service.CanMemberInvokeAgent)
		return data, err
	}
	initial, err := guard(src)
	if err != nil {
		t.Fatal(err)
	}
	f.Exec(t, "UPDATE agent_task_queue SET issue_snapshot=$2 WHERE id=$1", src, initial)
	f.Exec(t, "UPDATE agent SET model='reviewed-model' WHERE id=$1", f.agent)
	approval := runrecovery.Replacement{ID: "confirmed-alternative", FromScope: "old", ValidUntil: time.Now().Add(time.Hour), Reachable: true, CapabilitiesEquivalent: true, CostCeilingChecked: true, DataScopeChecked: true, SecurityEquivalent: true}
	from := runrecovery.QuotaScope{Workspace: f.WorkspaceID, ScopeID: "old", Provider: "codex", Model: "test-model", Runtimes: []string{f.runtime}, VerifiedAt: time.Now().Add(-time.Hour)}
	to := from
	to.ScopeID = "new"
	to.Model = "reviewed-model"
	set := func() {
		to.Replacements = []runrecovery.Replacement{approval}
		raw, err := json.Marshal([]runrecovery.QuotaScope{from, to})
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv("MULTICA_DISPATCH_QUOTA_SCOPES", string(raw))
	}
	set()
	call := func(actor pgtype.UUID, fresh bool, confirm string) (*db.AgentTaskQueue, error) {
		r := httptest.NewRequest(http.MethodPost, "/rerun", nil).WithContext(ctx)
		r.Header.Set("Idempotency-Key", "f5e9368a-da4b-4085-919b-61fc0871d582")
		r.Header.Set("Confirm-Dispatch-Alternative", confirm)
		r, ok := runrecovery.PrepareRerun(httptest.NewRecorder(), r, f.issue, fresh)
		if !ok {
			t.Fatal("request invalid")
		}
		return f.tasks.RerunIssue(r.Context(), f.issue.ID, src, pgtype.UUID{}, actor, fresh, func(db.Agent) bool { return true })
	}
	actor := uid(f.UserID)
	for _, req := range []struct {
		actor   pgtype.UUID
		fresh   bool
		confirm string
	}{{actor, true, ""}, {actor, false, approval.ID}, {src, true, approval.ID}} {
		if _, err := call(req.actor, req.fresh, req.confirm); !errors.Is(err, runrecovery.ErrConfirmation) {
			t.Fatalf("unauthorized approval: %v", err)
		}
	}
	to.ScopeID = from.ScopeID
	set()
	if _, err := call(actor, true, approval.ID); !errors.Is(err, runrecovery.ErrConfirmation) {
		t.Fatalf("shared grant accepted: %v", err)
	}
	to.ScopeID = "new"
	set()
	run, err := call(actor, true, approval.ID)
	if err != nil {
		t.Fatal(err)
	}
	claim, err := guard(run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err = runrecovery.CheckGuard(ctx, f.q, *run, claim, service.CanMemberInvokeAgent); err != nil {
		t.Fatal(err)
	}
	approval.CostCeilingChecked = false
	set()
	if err = runrecovery.CheckGuard(ctx, f.q, *run, claim, service.CanMemberInvokeAgent); !errors.Is(err, runrecovery.ErrConfirmation) {
		t.Fatalf("unapproved change at launch: %v", err)
	}
}
