package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
)

var (
	wakeupSharedAgent = directEntry("wakeup for the shared agent itself", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		reply := m.scheduleWakeup(t, m.source)
		m.tickWakeups(t)
		return reply
	})
)

func TestSharedAgentDispatchGate(t *testing.T) {
	runSharedAgentMatrix(t, []matrixRow{
		{autopilotOwnCopy, grantRevoked, matrixWant{}},
		{wakeupOwnCopy, grantRevoked, matrixWant{}},
		{wakeupOwnCopy, definitionUnshared, matrixWant{}},
		{wakeupOwnCopy, definitionArchived, matrixWant{}},
		{wakeupSharedAgent, copyReady, matrixWant{status: http.StatusForbidden, code: "wakeup_agent_not_invocable"}},
	})
}

func TestSharedAgentGatesAgreeOnRefusals(t *testing.T) {
	for _, tc := range []struct {
		name     string
		scenario matrixScenario
		ownCopy  bool
	}{
		{"own copy", grantRevoked, true},
		{"own copy", definitionUnshared, true},
		{"the shared agent itself", copyReady, false},
	} {
		t.Run(tc.name+"/"+tc.scenario.name, func(t *testing.T) { checkSharedAgentGates(t, tc.scenario, tc.ownCopy, false) })
	}
}

func TestSharedAgentWakeupRefusedAtSaveLeavesNoRule(t *testing.T) {
	m := newSharedAgentMatrix(t)
	if r := m.scheduleWakeup(t, m.source); r.status != http.StatusForbidden {
		t.Fatalf("wakeup for the shared agent: %d", r.status)
	}
	var rules int
	dbfx.QueryRow(t, "SELECT count(*) FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.source).Scan(&rules)
	if rules != 0 {
		t.Fatalf("%d rules were saved", rules)
	}
}

// A grant that is withdrawn for a while must not end the member's rule.
func TestSharedAgentWakeupWaitsForGrant(t *testing.T) {
	prepare := func(t *testing.T) (*sharedAgentMatrix, func() (on, off bool)) {
		m := newSharedAgentMatrix(t)
		if r := m.scheduleWakeup(t, m.leader); r.status != http.StatusCreated {
			t.Fatalf("schedule wakeup: %d", r.status)
		}
		return m, func() (on, off bool) {
			dbfx.QueryRow(t, "SELECT enabled, disabled_at IS NOT NULL FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.leader).Scan(&on, &off)
			return on, off
		}
	}
	unshare := func(t *testing.T, m *sharedAgentMatrix) { definitionUnshared.apply(t, m, m.source, m.leader) }

	t.Run("shared again", func(t *testing.T) {
		m, state := prepare(t)
		unshare(t, m)
		m.tickWakeups(t)
		if on, off := state(); !on || off || len(m.runs(t)) != 0 {
			t.Fatalf("while unshared: enabled=%v turned off=%v runs=%d", on, off, len(m.runs(t)))
		}
		dbfx.Exec(t, "UPDATE agent SET share_definition=true WHERE id=$1", m.source)
		m.tickWakeups(t)
		runs := m.runs(t)
		if len(runs) != 1 {
			t.Fatalf("%d runs after sharing again, want 1", len(runs))
		}
		for _, run := range runs {
			if run.agent != m.leader || run.originator != m.user {
				t.Fatalf("run is on %s", m.name(run.agent))
			}
		}
		var lastError *string
		dbfx.QueryRow(t, "SELECT last_error FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.leader).Scan(&lastError)
		if lastError != nil {
			t.Fatalf("the rule still reports %q", *lastError)
		}
	})
	t.Run("deadline passes", func(t *testing.T) {
		m, state := prepare(t)
		unshare(t, m)
		dbfx.Exec(t, "UPDATE issue_wakeup SET expires_at=now()-interval '1 second' WHERE issue_id=$1", m.issue)
		m.tickWakeups(t)
		var timedOut bool
		dbfx.QueryRow(t, "SELECT timed_out_at IS NOT NULL FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.leader).Scan(&timedOut)
		if on, _ := state(); on || !timedOut {
			t.Fatalf("after the deadline: enabled=%v timed out=%v", on, timedOut)
		}
	})
	t.Run("definition archived", func(t *testing.T) {
		m, state := prepare(t)
		definitionArchived.apply(t, m, m.source, m.leader)
		m.tickWakeups(t)
		if on, off := state(); on || !off {
			t.Fatalf("enabled=%v turned off=%v, want the rule turned off", on, off)
		}
	})
	t.Run("creator became a guest", func(t *testing.T) {
		m, state := prepare(t)
		initiatorGuest.apply(t, m, m.source, m.leader)
		m.tickWakeups(t)
		if on, off := state(); on || !off {
			t.Fatalf("enabled=%v turned off=%v, want the rule turned off", on, off)
		}
	})
}

func TestSharedAgentGateKeepsLookupFailures(t *testing.T) {
	m := newSharedAgentMatrix(t)
	for name, id := range map[string]string{"shared agent": m.source, "own copy": m.leader} {
		// A rolled-back transaction makes every later lookup fail.
		tx, err := testPool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		_ = tx.Rollback(t.Context())
		svc := &service.TaskService{Queries: testHandler.Queries}
		if allowed, err := svc.MemberMayInvokeAgent(t.Context(), parseUUID(id), parseUUID(m.user)); err != nil || allowed != (id == m.leader) {
			t.Fatalf("%s: allowed=%v err=%v", name, allowed, err)
		}
		svc.Queries = testHandler.Queries.WithTx(tx)
		if allowed, err := svc.MemberMayInvokeAgent(t.Context(), parseUUID(id), parseUUID(m.user)); err == nil || allowed {
			t.Fatalf("%s: a failed lookup read as allowed=%v, err=%v", name, allowed, err)
		}
	}
}
