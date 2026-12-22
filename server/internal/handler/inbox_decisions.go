package handler

import (
	"net/http"
	"strconv"

	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type inboxDecision struct {
	Kind       string `json:"kind"`
	ID         string `json:"id"`
	Title      string `json:"title"`
	Summary    string `json:"summary"`
	IssueID    string `json:"issue_id"`
	Identifier string `json:"identifier"`
	SessionID  string `json:"session_id"`
}

// ListInboxDecisions lists only actionable cards. Opening one still goes
// through the existing question, review or app approval handler.
func (h *Handler) ListInboxDecisions(w http.ResponseWriter, r *http.Request) {
	r, cancel := h.inboxReadRequest(r)
	defer cancel()
	uid, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ws := ctxWorkspaceID(r.Context())
	workspace, ok := parseUUIDOrBadRequest(w, ws, "workspace id")
	if !ok || !h.requireInboxOwnerAccess(w, r, uid, workspace) {
		return
	}
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, humanActorOnlyMessage)
		return
	}
	member, ok := h.workspaceMember(w, r, ws)
	if !ok {
		return
	}
	if projectaccess.IsGuestRole(member.Role) || uuidToString(member.UserID) != uid || member.WorkspaceID != workspace {
		writeError(w, http.StatusForbidden, "workspace member required")
		return
	}
	hidden, ok := h.requestInboxHiddenProjects(w, r, ws)
	if !ok {
		return
	}
	rows, err := h.Queries.ListInboxDecisions(r.Context(), db.ListInboxDecisionsParams{
		WorkspaceID: workspace, ViewerID: member.UserID, HiddenProjectIds: hidden.Param(),
		AppsEnabled:        h.Composio != nil && h.ConnectedApps != nil && h.composioMCPAppsEnabled(r.Context()),
		TerminalStatusKeys: h.projectStatusKeySets(r.Context(), workspace).terminal,
	})
	if err != nil {
		writeInboxReadError(w, err, "failed to list inbox decisions")
		return
	}
	prefix := h.getIssuePrefix(r.Context(), workspace)
	decisions := make([]inboxDecision, 0, len(rows))
	allowed := map[string]bool{}
	for _, row := range rows {
		if row.Kind == "question" {
			if _, checked := allowed[row.QuestionAgent]; !checked {
				agentID, err := util.ParseUUID(row.QuestionAgent)
				if err != nil {
					continue
				}
				agent, err := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{ID: agentID, WorkspaceID: workspace})
				if err != nil {
					writeInboxReadError(w, err, "failed to check question access")
					return
				}
				allowed[row.QuestionAgent] = h.canInvokeAgent(r.Context(), agent, "member", uid, uid, ws)
			}
			if !allowed[row.QuestionAgent] {
				continue
			}
		}
		identifier := ""
		if row.IssueID != "" && row.IssueNumber > 0 && prefix != "" {
			identifier = prefix + "-" + strconv.Itoa(int(row.IssueNumber))
		}
		decisions = append(decisions, inboxDecision{Kind: row.Kind, ID: row.ActionID, Title: row.Title, Summary: row.Summary, IssueID: row.IssueID, Identifier: identifier, SessionID: row.SessionID})
	}
	if err := r.Context().Err(); err != nil {
		writeInboxReadError(w, err, "failed to list inbox decisions")
		return
	}
	writeJSON(w, http.StatusOK, decisions)
}
