package handler

import (
	"maps"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// People the end of sharing took nothing from.
var (
	unsharedNoCopy = matrixScenario{"person without a copy", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
		definitionUnshared.apply(t, m, source, personal)
		noCopy.apply(t, m, source, personal)
	}}
	leaderNeverShared = matrixScenario{"leader was never shared", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
		definitionUnshared.apply(t, m, source, personal)
		dbfx.Exec(t, "DELETE FROM agent WHERE definition_source_id=$1", source)
	}}
	leadersOwner = matrixScenario{"the leader's owner", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
		definitionUnshared.apply(t, m, source, personal)
		dbfx.Exec(t, "UPDATE agent SET owner_id=$2, runtime_id=$3 WHERE id=$1", source, m.user, m.device)
	}}
)

// Retrying a run of the squad's leader by name follows the rule of a rerun
// without a name once the leader is no longer shared, whoever ran it.
func TestUnsharedLeaderRerunOfNamedRun(t *testing.T) {
	setup := func(t *testing.T, scenario matrixScenario, ownRun bool) (m *sharedAgentMatrix, run string) {
		m = newSharedAgentMatrix(t)
		m.letAuthorIn(t)
		m.assignToSquad(t)
		agent := m.source
		if ownRun {
			agent = m.leader
		}
		run = m.seedRun(t, agent, m.issue, testutil.Cols{"status": "failed", "is_leader_task": true, "squad_id": m.squad})
		m.seedRun(t, agent, m.issue, testutil.Cols{"status": "queued", "is_leader_task": true, "squad_id": m.squad})
		scenario.apply(t, m, m.source, m.leader)
		return m, run
	}
	wantRefused := func(t *testing.T, m *sharedAgentMatrix, before map[string]matrixRun, reply dispatchReply, reason DispatchReasonCode) {
		t.Helper()
		if reply.status != http.StatusForbidden || reply.Reason != string(reason) {
			t.Errorf("response = %d %q, want %d %q", reply.status, reply.Reason, http.StatusForbidden, reason)
		}
		if after := m.runs(t); !maps.Equal(before, after) {
			t.Errorf("runs changed from %+v to %+v", before, after)
		}
	}
	for _, ownRun := range []bool{false, true} {
		whose := "the author's run"
		if ownRun {
			whose = "the member's own run"
		}
		for _, scenario := range []matrixScenario{definitionUnshared, definitionUnsharedCopyArchived, definitionMadePrivate} {
			t.Run(whose+"/"+scenario.name, func(t *testing.T) {
				m, run := setup(t, scenario, ownRun)
				before := m.runs(t)
				wantRefused(t, m, before, m.rerun(t, map[string]any{"task_id": run}), ReasonSharedAgentUnavailable)
			})
		}
	}
	t.Run("by the run's own address", func(t *testing.T) {
		m, run := setup(t, definitionUnshared, false)
		before := m.runs(t)
		req := withURLParam(withChatTestWorkspaceCtx(t, newRequestAs(m.user, http.MethodPost, "/api/tasks/"+run+"/rerun", map[string]any{})), "taskId", run)
		wantRefused(t, m, before, m.send(t, testHandler.RerunTaskByUser, req), ReasonSharedAgentUnavailable)
	})
	// The leader is still shared: the author's agent runs for its author only.
	t.Run("the author's run/still shared", func(t *testing.T) {
		m, run := setup(t, copyReady, false)
		before := m.runs(t)
		wantRefused(t, m, before, m.rerun(t, map[string]any{"task_id": run}), ReasonInvocationNotAllowed)
	})
	for _, scenario := range []matrixScenario{unsharedNoCopy, leaderNeverShared, leadersOwner} {
		t.Run("the author's run/"+scenario.name, func(t *testing.T) {
			m, run := setup(t, scenario, false)
			before := m.runs(t)
			reply := m.rerun(t, map[string]any{"task_id": run})
			runs := m.newRuns(t, before)
			if reply.status != http.StatusAccepted || len(runs) != 1 || runs[0].agent != m.source || !runs[0].leader || runs[0].originator != m.user {
				t.Fatalf("response %d %q, runs %+v; want one leader run of the leader itself", reply.status, reply.Reason, runs)
			}
		})
	}
	// A run outside the squad role is an ordinary rerun of the agent it names.
	t.Run("a run outside the squad role", func(t *testing.T) {
		m, _ := setup(t, definitionUnshared, false)
		run := m.seedRun(t, m.source, m.issue, testutil.Cols{"status": "failed"})
		before := m.runs(t)
		reply := m.rerun(t, map[string]any{"task_id": run})
		runs := m.newRuns(t, before)
		if reply.status != http.StatusAccepted || len(runs) != 1 || runs[0].agent != m.source || runs[0].leader {
			t.Fatalf("response %d %q, runs %+v; want one plain run", reply.status, reply.Reason, runs)
		}
	})
}

// A thread that a leader answered in its squad role stays with that squad when
// the issue goes elsewhere, whether the first comment named the squad or its
// leader.
func TestUnsharedLeaderThreadsAfterTheIssueLeft(t *testing.T) {
	openings := map[string]func(m *sharedAgentMatrix) string{
		"mention leader": func(m *sharedAgentMatrix) string { return agentMention("Lead", m.source) + " begin" },
		"mention squad":  func(m *sharedAgentMatrix) string { return m.squadMention() + " begin" },
	}
	for name, content := range openings {
		// Whose agent answered: the author's, or the member's copy while the
		// leader was still shared.
		for _, answeredByCopy := range []bool{false, true} {
			for _, scenario := range []matrixScenario{definitionUnshared, definitionUnsharedCopyArchived, unsharedNoCopy} {
				who := "the leader"
				if answeredByCopy {
					who = "the member's copy"
				}
				if answeredByCopy && scenario.name == unsharedNoCopy.name {
					continue // a copy that answered was there
				}
				t.Run(name+"/answered by "+who+"/"+scenario.name, func(t *testing.T) {
					m := newSharedAgentMatrix(t)
					m.letAuthorIn(t)
					root := dbfx.Comment(t, m.issue, content(m), testutil.Cols{"author_type": "member", "author_id": m.user})
					agent := m.source
					if answeredByCopy {
						agent = m.leader
					}
					m.seedRun(t, agent, m.issue, testutil.Cols{"status": "completed", "trigger_comment_id": root, "is_leader_task": true, "squad_id": m.squad})
					scenario.apply(t, m, m.source, m.leader)
					before := m.runs(t)
					reply := m.comment(t, "And also this", root)
					runs := m.newRuns(t, before)
					if scenario.name == unsharedNoCopy.name {
						if len(runs) != 1 || runs[0].agent != m.source {
							t.Fatalf("runs = %+v, want the agent that answered to continue", runs)
						}
						return
					}
					if status, reason := reply.outcome(); len(runs) != 0 || status != DispatchBlocked || reason != ReasonSharedAgentUnavailable {
						t.Fatalf("runs = %+v, outcomes %+v; want the agent reported as unavailable", runs, reply.Triggers)
					}
				})
			}
		}
	}
	t.Run("direct mention", func(t *testing.T) {
		m := newSharedAgentMatrix(t)
		m.letAuthorIn(t)
		definitionUnshared.apply(t, m, m.source, m.leader)
		root := m.comment(t, agentMention("Lead", m.source)+" please look", "")
		m.finishQueuedRuns(t, m.source)
		before := m.runs(t)
		m.comment(t, "And also this", root.ID)
		if runs := m.newRuns(t, before); len(runs) != 1 || runs[0].agent != m.source || runs[0].leader {
			t.Fatalf("runs = %+v, want the agent that answered to continue", runs)
		}
	})
	// The leader is still shared: both openings continue with the member's copy.
	for name, content := range openings {
		t.Run(name+"/still shared", func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			m.assignToSquad(t)
			root := m.comment(t, content(m), "")
			m.finishRun(t, m.startRun(t))
			dbfx.Exec(t, "UPDATE issue SET assignee_type='member', assignee_id=$2 WHERE id=$1", m.issue, m.user)
			before := m.runs(t)
			reply := m.comment(t, "And also this", root.ID)
			if runs := m.newRuns(t, before); len(runs) != 1 || runs[0].agent != m.leader || !runs[0].leader || runs[0].squad != m.squad {
				t.Fatalf("runs = %+v, outcomes %+v; want the member's copy to continue", runs, reply.Triggers)
			}
		})
	}
}

// refusedWakes counts the timeline entries that say a wakeup started nothing
// because the shared agent is unavailable.
func (m *sharedAgentMatrix) refusedWakes(t *testing.T) int {
	t.Helper()
	return dbfx.Count(t, `SELECT count(*) FROM activity_log WHERE issue_id=$1 AND action='wakeup_triggered'
		AND details->>'outcome'='none' AND details->>'reason'=$2 AND details->>'target_id'=$3`, m.issue, string(ReasonTargetUnavailable), m.source)
}

// A check-in a member scheduled for the leader is for that member.
func TestUnsharedLeaderCheckIn(t *testing.T) {
	setup := func(t *testing.T, scenario matrixScenario) *sharedAgentMatrix {
		m := newSharedAgentMatrix(t)
		m.letAuthorIn(t)
		m.assignToSquad(t)
		scenario.apply(t, m, m.source, m.leader)
		if r := m.scheduleWakeup(t, m.source); r.status != http.StatusCreated {
			t.Fatalf("schedule check-in: %d %q", r.status, r.Code)
		}
		return m
	}
	for _, scenario := range []matrixScenario{definitionUnshared, definitionUnsharedCopyArchived} {
		t.Run(scenario.name, func(t *testing.T) {
			m := setup(t, scenario)
			m.tickWakeups(t)
			m.tickWakeups(t)
			if runs := m.runs(t); len(runs) != 0 {
				t.Fatalf("runs = %+v, want none", runs)
			}
			if n := m.refusedWakes(t); n != 1 {
				t.Fatalf("%d timeline entries say why, want one", n)
			}
			var on, pending bool
			dbfx.QueryRow(t, `SELECT enabled, EXISTS(SELECT 1 FROM issue_wakeup_receipt r WHERE r.wakeup_id=w.id AND r.processed_at IS NULL) FROM issue_wakeup w WHERE issue_id=$1 AND agent_id=$2`, m.issue, m.source).Scan(&on, &pending)
			if on || pending {
				t.Fatalf("enabled=%v, input pending=%v; want the one-time check-in to be over", on, pending)
			}
		})
	}
	for _, scenario := range []matrixScenario{unsharedNoCopy, leaderNeverShared, leadersOwner} {
		t.Run(scenario.name, func(t *testing.T) {
			m := setup(t, scenario)
			m.tickWakeups(t)
			runs := m.newRuns(t, nil)
			if len(runs) != 1 || runs[0].agent != m.source || !runs[0].leader || runs[0].squad != m.squad || runs[0].originator != m.user {
				t.Fatalf("runs = %+v, want one leader run of the leader itself", runs)
			}
		})
	}
	// The agent may become private after the check-in was set.
	state := func(t *testing.T, m *sharedAgentMatrix) (on, pending bool, lastError string) {
		dbfx.QueryRow(t, `SELECT enabled, EXISTS(SELECT 1 FROM issue_wakeup_receipt r WHERE r.wakeup_id=w.id AND r.processed_at IS NULL), COALESCE(last_error,'')
			FROM issue_wakeup w WHERE issue_id=$1 AND agent_id=$2`, m.issue, m.source).Scan(&on, &pending, &lastError)
		return on, pending, lastError
	}
	t.Run(definitionMadePrivate.name, func(t *testing.T) {
		m := setup(t, definitionUnshared)
		definitionMadePrivate.apply(t, m, m.source, m.leader)
		m.tickWakeups(t)
		m.tickWakeups(t)
		on, pending, lastError := state(t, m)
		if runs := m.runs(t); len(runs) != 0 || m.refusedWakes(t) != 1 || on || pending || lastError != "" {
			t.Fatalf("runs %+v, %d entries, enabled=%v, input pending=%v, last error %q; want it over with one entry", runs, m.refusedWakes(t), on, pending, lastError)
		}
	})
	t.Run(definitionMadePrivate.name+"/recurring with a run waiting", func(t *testing.T) {
		m := setup(t, unsharedNoCopy)
		dbfx.Exec(t, "UPDATE issue_wakeup SET kind='every', mode='continuous', interval_seconds=60 WHERE issue_id=$1 AND agent_id=$2", m.issue, m.source)
		m.tickWakeups(t)
		dbfx.Agent(t, "Late copy", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": m.source})
		definitionMadePrivate.apply(t, m, m.source, m.leader)
		dbfx.Exec(t, "UPDATE issue_wakeup SET next_fire_at=now()-interval '1 second' WHERE issue_id=$1 AND agent_id=$2", m.issue, m.source)
		m.tickWakeups(t)
		on, pending, _ := state(t, m)
		runs := m.newRuns(t, nil)
		if len(runs) != 1 || runs[0].status != "cancelled" || m.refusedWakes(t) != 1 || !on || pending {
			t.Fatalf("runs %+v, %d entries, enabled=%v, input pending=%v; want the waiting run withdrawn, one entry and the schedule on", runs, m.refusedWakes(t), on, pending)
		}
	})
	// Any other reason the member may not run the agent still ends the check-in.
	for name, change := range map[string]func(t *testing.T, m *sharedAgentMatrix){
		"member has no copy": func(t *testing.T, m *sharedAgentMatrix) { noCopy.apply(t, m, m.source, m.leader) },
		"member is a guest":  func(t *testing.T, m *sharedAgentMatrix) { initiatorGuest.apply(t, m, m.source, m.leader) },
		"agent is archived":  func(t *testing.T, m *sharedAgentMatrix) { definitionArchived.apply(t, m, m.source, m.leader) },
		"member lost the project": func(t *testing.T, m *sharedAgentMatrix) {
			dbfx.Exec(t, "DELETE FROM project_member WHERE user_id=$1", m.user)
		},
		"issue left the squad": func(t *testing.T, m *sharedAgentMatrix) {
			dbfx.Exec(t, "UPDATE issue SET assignee_type='member', assignee_id=$2 WHERE id=$1", m.issue, m.user)
		},
	} {
		t.Run(definitionMadePrivate.name+"/"+name, func(t *testing.T) {
			m := setup(t, definitionUnshared)
			definitionMadePrivate.apply(t, m, m.source, m.leader)
			change(t, m)
			m.tickWakeups(t)
			on, pending, lastError := state(t, m)
			if len(m.runs(t)) != 0 || m.refusedWakes(t) != 0 || on || pending || lastError == "" {
				t.Fatalf("runs %+v, %d entries, enabled=%v, input pending=%v, last error %q; want it switched off", m.runs(t), m.refusedWakes(t), on, pending, lastError)
			}
		})
	}
	// On an issue the squad does not hold, the agent is woken outside the role.
	t.Run("issue is not the squad's", func(t *testing.T) {
		m := setup(t, definitionUnshared)
		dbfx.Exec(t, "UPDATE issue SET assignee_type='member', assignee_id=$2 WHERE id=$1", m.issue, m.user)
		m.tickWakeups(t)
		if runs := m.newRuns(t, nil); len(runs) != 1 || runs[0].agent != m.source || runs[0].leader {
			t.Fatalf("runs = %+v, want one plain run", runs)
		}
	})
	// A schedule keeps going without repeating itself on the timeline.
	t.Run("recurring", func(t *testing.T) {
		m := setup(t, definitionUnshared)
		due := func() {
			dbfx.Exec(t, "UPDATE issue_wakeup SET next_fire_at=now()-interval '1 second' WHERE issue_id=$1 AND agent_id=$2", m.issue, m.source)
			m.tickWakeups(t)
		}
		dbfx.Exec(t, "UPDATE issue_wakeup SET kind='every', mode='continuous', interval_seconds=60 WHERE issue_id=$1 AND agent_id=$2", m.issue, m.source)
		due()
		due()
		var on bool
		dbfx.QueryRow(t, "SELECT enabled AND next_fire_at > now() FROM issue_wakeup WHERE issue_id=$1 AND agent_id=$2", m.issue, m.source).Scan(&on)
		if runs := m.runs(t); len(runs) != 0 || m.refusedWakes(t) != 1 || !on {
			t.Fatalf("runs %+v, %d entries, still scheduled %v; want no run, one entry and the schedule on", runs, m.refusedWakes(t), on)
		}
		// It resumes with the issue, and a refusal after that is news again.
		dbfx.Exec(t, "UPDATE issue SET assignee_type='member', assignee_id=$2 WHERE id=$1", m.issue, m.user)
		due()
		if len(m.finishQueued(t)) != 1 {
			t.Fatal("the schedule did not resume outside the squad")
		}
		m.assignToSquad(t)
		due()
		if runs := m.runs(t); len(runs) != 1 || m.refusedWakes(t) != 2 {
			t.Fatalf("runs %+v, %d entries; want no further run and a second entry", runs, m.refusedWakes(t))
		}
	})
	t.Run("deadline", func(t *testing.T) {
		m := setup(t, definitionUnshared)
		dbfx.Exec(t, `UPDATE issue_wakeup SET kind='event', mode='continuous', event_types=ARRAY['comment.created'], next_fire_at=NULL, on_timeout='wake', expires_at=now()-interval '1 second' WHERE issue_id=$1 AND agent_id=$2`, m.issue, m.source)
		m.tickWakeups(t)
		claims := dbfx.Count(t, "SELECT count(*) FROM activity_log WHERE issue_id=$1 AND action='wakeup_timed_out' AND details->>'woke'='true'", m.issue)
		ended := dbfx.Count(t, "SELECT count(*) FROM activity_log WHERE issue_id=$1 AND action='wakeup_timed_out'", m.issue)
		if len(m.runs(t)) != 0 || m.refusedWakes(t) != 1 || claims != 0 || ended != 1 {
			t.Fatalf("runs %+v, %d refusals, %d ends, %d of them claiming a wake", m.runs(t), m.refusedWakes(t), ended, claims)
		}
	})
}

// finishQueued completes every run that has not started and lists them.
func (m *sharedAgentMatrix) finishQueued(t *testing.T) (ids []string) {
	t.Helper()
	for id, r := range m.runs(t) {
		if r.status == "queued" {
			m.finishRun(t, id)
			ids = append(ids, id)
		}
	}
	return ids
}

// A squad's autopilot runs for whoever pressed "run now", else for the member
// who set up the trigger, never for whoever else created the autopilot.
func TestUnsharedLeaderAutopilot(t *testing.T) {
	issues := func(t *testing.T, ap string) int {
		return dbfx.Count(t, "SELECT count(*) FROM issue WHERE origin_type='autopilot' AND origin_id=$1", ap)
	}
	setup := func(t *testing.T, scenario matrixScenario, mode string) (*sharedAgentMatrix, db.Autopilot, pgtype.UUID) {
		m := newSharedAgentMatrix(t)
		scenario.apply(t, m, m.source, m.leader)
		saved := m.saveAutopilot(t, "squad", m.squad)
		if saved.status != http.StatusCreated {
			t.Fatalf("save autopilot: %d %q", saved.status, saved.Code)
		}
		dbfx.Cleanup(t, "DELETE FROM issue WHERE origin_type='autopilot' AND origin_id=$1", saved.ID)
		dbfx.Exec(t, "UPDATE autopilot SET execution_mode=$2, status='active' WHERE id=$1", saved.ID, mode)
		trigger := dbfx.Insert(t, "autopilot_trigger", testutil.Cols{"autopilot_id": saved.ID, "kind": "schedule", "enabled": true, "cron_expression": "0 0 * * *", "timezone": "UTC", "created_by_type": "member", "created_by_id": m.user})
		ap, err := testHandler.Queries.GetAutopilot(t.Context(), parseUUID(saved.ID))
		if err != nil {
			t.Fatal(err)
		}
		return m, ap, parseUUID(trigger)
	}
	starts := map[string]func(t *testing.T, m *sharedAgentMatrix, ap db.Autopilot, trigger pgtype.UUID){
		"run now": func(t *testing.T, m *sharedAgentMatrix, ap db.Autopilot, _ pgtype.UUID) {
			id := uuidToString(ap.ID)
			req := newRequestAs(m.user, http.MethodPost, "/api/autopilots/"+id+"/trigger?workspace_id="+testWorkspaceID, nil)
			reply := m.send(t, testHandler.TriggerAutopilot, withURLParam(req, "id", id))
			if reply.status != http.StatusOK {
				t.Fatalf("trigger: %d %q", reply.status, reply.Code)
			}
		},
		"schedule": func(t *testing.T, _ *sharedAgentMatrix, ap db.Autopilot, trigger pgtype.UUID) {
			if _, err := testHandler.AutopilotService.DispatchAutopilot(t.Context(), ap, trigger, "schedule", nil); err != nil {
				t.Fatal(err)
			}
		},
		"webhook": func(t *testing.T, m *sharedAgentMatrix, ap db.Autopilot, trigger pgtype.UUID) {
			delivery := dbfx.Insert(t, "webhook_delivery", testutil.Cols{"workspace_id": testWorkspaceID, "autopilot_id": uuidToString(ap.ID), "trigger_id": uuidToString(trigger), "provider": "generic", "status": "queued", "raw_body": []byte("{}"), "selected_headers": "{}"})
			if _, err := testHandler.AutopilotService.DispatchAutopilotForWebhookDelivery(t.Context(), ap, trigger, []byte("{}"), parseUUID(delivery)); err != nil {
				t.Fatal(err)
			}
		},
	}
	lastRun := func(t *testing.T, ap db.Autopilot) (status, code string) {
		dbfx.QueryRow(t, "SELECT status, COALESCE(reason_code,'') FROM autopilot_run WHERE autopilot_id=$1 ORDER BY created_at DESC LIMIT 1", uuidToString(ap.ID)).Scan(&status, &code)
		return status, code
	}
	for _, mode := range []string{"run_only", "create_issue"} {
		for name, start := range starts {
			for _, scenario := range []matrixScenario{definitionUnshared, definitionUnsharedCopyArchived} {
				t.Run(mode+"/"+name+"/"+scenario.name, func(t *testing.T) {
					m, ap, trigger := setup(t, scenario, mode)
					start(t, m, ap, trigger)
					status, code := lastRun(t, ap)
					if n := issues(t, uuidToString(ap.ID)); len(m.runs(t)) != 0 || n != 0 || status != "skipped" || code != string(ReasonSharedAgentUnavailable) {
						t.Fatalf("runs %+v, %d issues, autopilot run %s (%q); want it skipped as unavailable", m.runs(t), n, status, code)
					}
				})
			}
			for _, scenario := range []matrixScenario{unsharedNoCopy, leaderNeverShared, leadersOwner} {
				t.Run(mode+"/"+name+"/"+scenario.name, func(t *testing.T) {
					m, ap, trigger := setup(t, scenario, mode)
					start(t, m, ap, trigger)
					if runs := m.newRuns(t, nil); len(runs) != 1 || runs[0].agent != m.source || runs[0].originator != m.user {
						t.Fatalf("runs = %+v, want one of the leader itself", runs)
					}
				})
			}
		}
	}
	t.Run("run now by somebody without a copy", func(t *testing.T) {
		m, ap, trigger := setup(t, definitionUnshared, "run_only")
		colleague, _ := addWorkflowTestMember(t, "colleague")
		dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": m.source, "target_type": "member", "target_id": colleague})
		if _, code, err := testHandler.AutopilotService.DispatchAutopilotManual(t.Context(), ap, pgtype.UUID{}, nil, parseUUID(colleague)); err != nil || code != "" {
			t.Fatalf("code %q, err %v", code, err)
		}
		if runs := m.newRuns(t, nil); len(runs) != 1 || runs[0].agent != m.source || runs[0].originator != colleague {
			t.Fatalf("runs = %+v, want one for the colleague", runs)
		}
		// The schedule stays the trigger creator's.
		if _, err := testHandler.AutopilotService.DispatchAutopilot(t.Context(), ap, trigger, "schedule", nil); err != nil {
			t.Fatal(err)
		}
		if status, _ := lastRun(t, ap); status != "skipped" || len(m.runs(t)) != 1 {
			t.Fatalf("scheduled run is %s with %d runs, want it skipped", status, len(m.runs(t)))
		}
	})
	// The answer can change between admission and the run.
	for _, mode := range []string{"run_only", "create_issue"} {
		t.Run(mode+"/refused after admission", func(t *testing.T) {
			m, ap, trigger := setup(t, unsharedNoCopy, mode)
			delivery := parseUUID(dbfx.Insert(t, "webhook_delivery", testutil.Cols{"workspace_id": testWorkspaceID, "autopilot_id": uuidToString(ap.ID), "trigger_id": uuidToString(trigger), "provider": "generic", "status": "queued", "raw_body": []byte("{}"), "selected_headers": "{}"}))
			if run, err := testHandler.AutopilotService.AdmitAutopilotWebhookDelivery(t.Context(), ap, trigger, []byte("{}"), delivery); err != nil || run.Status == "skipped" {
				t.Fatalf("admission: %+v, %v", run, err)
			}
			dbfx.Agent(t, "Late copy", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": m.source})
			if _, err := testHandler.AutopilotService.DispatchAutopilotForWebhookDelivery(t.Context(), ap, trigger, []byte("{}"), delivery); err != nil {
				t.Fatal(err)
			}
			if n := issues(t, uuidToString(ap.ID)); len(m.runs(t)) != 0 || n != 0 {
				t.Fatalf("runs %+v, %d issues; want nothing started", m.runs(t), n)
			}
			if status, code := lastRun(t, ap); status != "skipped" || code != string(ReasonSharedAgentUnavailable) {
				t.Fatalf("autopilot run %s (%q), want it skipped as unavailable", status, code)
			}
		})
	}
	// The process stopped after it had created the issue and before it queued
	// the task.
	t.Run("create_issue/refused during crash repair", func(t *testing.T) {
		m, ap, trigger := setup(t, unsharedNoCopy, "create_issue")
		delivery := parseUUID(dbfx.Insert(t, "webhook_delivery", testutil.Cols{"workspace_id": testWorkspaceID, "autopilot_id": uuidToString(ap.ID), "trigger_id": uuidToString(trigger), "provider": "generic", "status": "queued", "raw_body": []byte("{}"), "selected_headers": "{}"}))
		dispatch := func() (*db.AutopilotRun, error) {
			return testHandler.AutopilotService.DispatchAutopilotForWebhookDelivery(t.Context(), ap, trigger, []byte("{}"), delivery)
		}
		if run, err := dispatch(); err != nil || run.Status != "issue_created" {
			t.Fatalf("dispatch: %+v, %v", run, err)
		}
		dbfx.Exec(t, "DELETE FROM agent_task_queue WHERE agent_id=$1", m.source)
		late := dbfx.Agent(t, "Late copy", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": m.source})
		check := func() {
			t.Helper()
			run, err := dispatch()
			if err != nil || run.Status != "skipped" || run.ReasonCode.String != string(ReasonSharedAgentUnavailable) {
				t.Fatalf("repair returned %+v, %v; want a skipped run", run, err)
			}
			status, code := lastRun(t, ap)
			reasons := dbfx.Count(t, "SELECT count(*) FROM autopilot_run WHERE autopilot_id=$1 AND failure_reason <> ''", uuidToString(ap.ID))
			if len(m.runs(t)) != 0 || issues(t, uuidToString(ap.ID)) != 1 || status != "skipped" || code != string(ReasonSharedAgentUnavailable) || reasons != 1 {
				t.Fatalf("runs %+v, autopilot run %s (%q), %d reasons; want it skipped as unavailable", m.runs(t), status, code, reasons)
			}
		}
		check()
		// A replay of the delivery does not take the decision back.
		dbfx.Exec(t, "DELETE FROM agent WHERE id=$1", late)
		check()
	})
	// A run that had already ended keeps what it ended with.
	t.Run("create_issue/crash repair leaves an ended run alone", func(t *testing.T) {
		m, ap, trigger := setup(t, unsharedNoCopy, "create_issue")
		delivery := parseUUID(dbfx.Insert(t, "webhook_delivery", testutil.Cols{"workspace_id": testWorkspaceID, "autopilot_id": uuidToString(ap.ID), "trigger_id": uuidToString(trigger), "provider": "generic", "status": "queued", "raw_body": []byte("{}"), "selected_headers": "{}"}))
		dispatch := func() (*db.AutopilotRun, error) {
			return testHandler.AutopilotService.DispatchAutopilotForWebhookDelivery(t.Context(), ap, trigger, []byte("{}"), delivery)
		}
		if run, err := dispatch(); err != nil || run.Status != "issue_created" {
			t.Fatalf("dispatch: %+v, %v", run, err)
		}
		dbfx.Exec(t, "DELETE FROM agent_task_queue WHERE agent_id=$1", m.source)
		dbfx.Exec(t, "UPDATE autopilot_run SET status='failed', failure_reason='earlier', completed_at=now() WHERE autopilot_id=$1", uuidToString(ap.ID))
		dbfx.Agent(t, "Late copy", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": m.source})
		if run, err := dispatch(); err == nil {
			t.Fatalf("repair returned %+v without an error", run)
		}
		status, code := lastRun(t, ap)
		kept := dbfx.Count(t, "SELECT count(*) FROM autopilot_run WHERE autopilot_id=$1 AND failure_reason='earlier'", uuidToString(ap.ID))
		if len(m.runs(t)) != 0 || status != "failed" || code != "" || kept != 1 {
			t.Fatalf("runs %+v, autopilot run %s (%q), %d kept; want the failed run unchanged", m.runs(t), status, code, kept)
		}
	})
	// The leader of a squad led by a personal copy is judged as before.
	t.Run("squad led by a personal copy", func(t *testing.T) {
		m := newSharedAgentMatrix(t)
		dbfx.Exec(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", m.squad, m.leader)
		dbfx.Cleanup(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", m.squad, m.source)
		saved := m.saveAutopilot(t, "squad", m.squad)
		ap, err := testHandler.Queries.GetAutopilot(t.Context(), parseUUID(saved.ID))
		if err != nil {
			t.Fatal(err)
		}
		if _, code, err := testHandler.AutopilotService.DispatchAutopilotManual(t.Context(), ap, pgtype.UUID{}, nil, parseUUID(m.user)); err != nil || code != "" {
			t.Fatalf("code %q, err %v", code, err)
		}
		if runs := m.newRuns(t, nil); len(runs) != 1 || runs[0].agent != m.leader {
			t.Fatalf("runs = %+v, want one on the named copy", runs)
		}
	})
}
