package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// What sharing refuses at save time, and that rows saved before keep working.

func TestSharedAgentAutopilotRefusalCodes(t *testing.T) {
	m := newSharedAgentMatrix(t)
	for _, tc := range []struct{ kind, id, code string }{
		{"agent", m.source, codeAutopilotSharedAgent},
		{"squad", m.squad, codeAutopilotSharedSquad},
	} {
		if r := m.saveAutopilot(t, tc.kind, tc.id); r.status != http.StatusBadRequest || r.Code != tc.code {
			t.Errorf("%s: %d %q, want 400 %q", tc.kind, r.status, r.Code, tc.code)
		}
	}
}

func TestSharedAgentWorkflowStepRefusesCopy(t *testing.T) {
	m := newSharedAgentMatrix(t)
	// m.personal is the caller's own copy, which the assignment gate lets through.
	handler := func(id string) map[string]any { return map[string]any{"type": "agent", "id": id} }
	step := func(key, id string) map[string]any {
		return map[string]any{"status_key": key, "handler": handler(id), "instructions": "Do it."}
	}
	refused := func(t *testing.T, r dispatchReply) {
		t.Helper()
		if r.status != http.StatusBadRequest || r.Code != codeWorkflowStepPersonalCopy {
			t.Errorf("got %d %q, want 400 %q", r.status, r.Code, codeWorkflowStepPersonalCopy)
		}
	}
	update := func(t *testing.T, id string, body map[string]any) dispatchReply {
		t.Helper()
		return m.send(t, testHandler.UpdateIssueWorkflow, withURLParam(workflowRequest(http.MethodPatch, "/api/issue-workflows/"+id, body), "id", id))
	}
	handoff := func(t *testing.T, id, key, agent string) dispatchReply {
		t.Helper()
		return m.send(t, testHandler.SetIssueWorkflowHandoff, withURLParams(workflowRequest(http.MethodPut, "/api/issue-workflows/"+id+"/handoffs/"+key,
			map[string]any{"handler": handler(agent), "instructions": "Do it."}), "id", id, "status", key))
	}

	refused(t, m.send(t, testHandler.CreateIssueWorkflow, workflowRequest(http.MethodPost, "/api/issue-workflows", map[string]any{
		"name": "Copy " + workflowTestSuffix(), "steps": []map[string]any{step("in_progress", m.personal)},
	})))
	wf := createTestWorkflow(t, "Steps "+workflowTestSuffix(), "in_progress", "in_review")
	refused(t, update(t, wf.ID, map[string]any{"steps": []map[string]any{step("in_progress", m.personal)}}))
	refused(t, handoff(t, wf.ID, "in_progress", m.personal))
	if r := handoff(t, wf.ID, "in_progress", m.source); r.status != http.StatusOK {
		t.Fatalf("the shared agent itself: %d %q", r.status, r.Code)
	}

	// Saved before copies were refused.
	dbfx.Exec(t, "UPDATE issue_workflow SET steps=replace(steps::text,$2,$3)::jsonb WHERE id=$1", wf.ID, m.source, m.personal)
	var loaded IssueWorkflowResponse
	testutil.Call(t, testHandler.GetIssueWorkflow, withURLParam(workflowRequest(http.MethodGet, "/api/issue-workflows/"+wf.ID, nil), "id", wf.ID)).Want(http.StatusOK).JSON(&loaded)
	kept := false
	for _, s := range loaded.Steps {
		kept = kept || s.Handler.ID == m.personal
	}
	if !kept {
		t.Fatalf("the saved copy is not loaded: %+v", loaded.Steps)
	}
	if r := update(t, wf.ID, map[string]any{"name": "Renamed " + workflowTestSuffix()}); r.status != http.StatusOK {
		t.Errorf("rename: %d %q", r.status, r.Code)
	}
	if r := update(t, wf.ID, map[string]any{"steps": []map[string]any{step("in_progress", m.personal), {"status_key": "in_review"}}}); r.status != http.StatusOK {
		t.Errorf("save with the untouched step: %d %q", r.status, r.Code)
	}
}

func TestSharedAgentProjectLeadRefusesCopy(t *testing.T) {
	m := newSharedAgentMatrix(t)
	lead := func(id string) map[string]any { return map[string]any{"lead_type": "agent", "lead_id": id} }
	refused := func(t *testing.T, r dispatchReply) {
		t.Helper()
		if r.status != http.StatusBadRequest || r.Code != codeProjectLeadPersonalCopy {
			t.Errorf("got %d %q, want 400 %q", r.status, r.Code, codeProjectLeadPersonalCopy)
		}
	}
	project := createWorkflowTestProject(t, "Lead "+workflowTestSuffix())
	update := func(t *testing.T, body map[string]any) dispatchReply {
		t.Helper()
		return m.send(t, testHandler.UpdateProject, withURLParam(workflowRequest(http.MethodPut, "/api/projects/"+project, body), "id", project))
	}

	created := lead(m.personal)
	created["title"] = "Lead " + workflowTestSuffix()
	refused(t, m.send(t, testHandler.CreateProject, workflowRequest(http.MethodPost, "/api/projects", created)))
	refused(t, update(t, lead(m.personal)))
	if r := update(t, lead(m.source)); r.status != http.StatusOK {
		t.Fatalf("the shared agent itself: %d %q", r.status, r.Code)
	}

	// Saved before copies were refused.
	dbfx.Exec(t, "UPDATE project SET lead_id=$2 WHERE id=$1", project, m.personal)
	var loaded ProjectResponse
	testutil.Call(t, testHandler.GetProject, withURLParam(workflowRequest(http.MethodGet, "/api/projects/"+project, nil), "id", project)).Want(http.StatusOK).JSON(&loaded)
	if loaded.LeadID == nil || *loaded.LeadID != m.personal {
		t.Fatalf("loaded lead %v, want the saved copy", loaded.LeadID)
	}
	same := lead(m.personal)
	same["title"] = "Renamed " + workflowTestSuffix()
	for _, body := range []map[string]any{{"title": "Other"}, same} {
		if r := update(t, body); r.status != http.StatusOK {
			t.Errorf("update %v: %d %q", body, r.status, r.Code)
		}
	}
}
