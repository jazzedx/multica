package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// MULT-276: records one human choice for a gate precheck confirm item as a
// `/note` timeline comment carrying the pipeline:gate-decision marker. All
// validation (current gate, item, option) delegates to requirementmgmt; the
// handler only wires auth, issue access and the comment write. Never available
// to AI actors (RequireHumanActor on the route).

type requirementGateDecisionRequest struct {
	IssueID  string `json:"issueId"`
	GateID   string `json:"gateId"`
	ItemID   string `json:"itemId"`
	OptionID string `json:"optionId"`
}

func (h *Handler) RequirementGateDecisionSave(w http.ResponseWriter, r *http.Request) {
	userID, workspaceID, ok := h.p3RequireMember(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	var req requirementGateDecisionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.GateID = strings.TrimSpace(req.GateID)
	if !requirementmgmt.ValidGateID(req.GateID) {
		writeError(w, http.StatusBadRequest, "unknown gateId")
		return
	}
	issueUUID, ok := parseUUIDOrBadRequest(w, req.IssueID, "issueId")
	if !ok {
		return
	}
	issue, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
		ID: issueUUID, WorkspaceID: workspaceUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "issue not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return
	}
	if !h.requireProjectVisible(w, r, workspaceID, issue.ProjectID, http.StatusNotFound, "issue not found") {
		return
	}
	labels, err := h.Queries.ListLabelsByIssue(r.Context(), db.ListLabelsByIssueParams{
		IssueID: issue.ID, WorkspaceID: workspaceUUID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue labels")
		return
	}
	if !issueHasLabel(labels, requirementmgmt.RequirementLabelName) {
		writeError(w, http.StatusBadRequest, "issue is not a requirement (missing 需求 label)")
		return
	}
	properties, err := h.Queries.ListIssueProperties(r.Context(), db.ListIssuePropertiesParams{
		WorkspaceID: workspaceUUID, IncludeArchived: true,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load requirement properties")
		return
	}
	requirementType, _ := requirementTypeOf(issue, properties)
	isDevGate := requirementmgmt.IsDevGate(req.GateID)
	title := requirementmgmt.GateTitle(req.GateID)
	blocked := func(problems []string) {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "requirement_gate_blocked",
			"error":    strings.Join(problems, "；"),
			"problems": problems,
		})
	}
	if requirementType == requirementmgmt.RequirementTypeLightweight && !isDevGate && !requirementmgmt.AnalysisGateAllowed(requirementType, req.GateID) {
		blocked([]string{"轻量需求仅需一次合并设计确认，跳过其他分析确认"})
		return
	}

	comments, err := h.Queries.ListCommentsForIssue(r.Context(), db.ListCommentsForIssueParams{
		IssueID: issue.ID, WorkspaceID: workspaceUUID, Limit: 500,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue timeline")
		return
	}
	contents := make([]string, 0, len(comments))
	for _, comment := range comments {
		contents = append(contents, comment.Content)
	}
	approved, artifacts := requirementmgmt.ReadFlowMarkers(contents)
	decisions := requirementmgmt.ReadGateDecisions(contents)
	for _, approvedGate := range approved {
		if approvedGate == req.GateID {
			blocked([]string{"门禁「" + title + "」已通过，不能继续决策"})
			return
		}
	}
	var orderProblems []string
	if isDevGate {
		orderProblems = requirementmgmt.DevGateProblems(req.GateID, requirementType, approved)
	} else {
		orderProblems = requirementmgmt.ChannelGateProblems(requirementType, req.GateID, approved)
	}
	if len(orderProblems) > 0 {
		blocked(append([]string{"门禁「" + title + "」当前不可决策"}, orderProblems...))
		return
	}

	knowledgeStatus := map[string]string{}
	knowledgeEntries := map[string]requirementmgmt.GateKnowledgeEntry{}
	report := requirementmgmt.AnalysisArtifacts(artifacts)
	gateInput := requirementmgmt.GatePrecheckInput{
		RequirementType:  requirementType,
		GateID:           req.GateID,
		Description:      issue.Description.String,
		Comments:         contents,
		ApprovedGates:    approved,
		Artifacts:        artifacts,
		KnowledgeStatus:  knowledgeStatus,
		KnowledgeEntries: knowledgeEntries,
	}
	if !isDevGate && issue.ProjectID.Valid {
		if project, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
			ID: issue.ProjectID, WorkspaceID: workspaceUUID,
		}); err == nil {
			if catalog, err := knowledgebase.LoadCatalog(r.Context(), h.Queries, workspaceUUID, util.UUIDToString(issue.ProjectID), project.Title); err == nil && catalog != nil {
				for _, category := range catalog.Knowledge {
					for _, entry := range category.Entries {
						upper := strings.ToUpper(strings.TrimSpace(entry.ID))
						knowledgeStatus[upper] = entry.Status
						if upper != "" {
							knowledgeEntries[upper] = requirementmgmt.GateKnowledgeEntry{
								ID: entry.ID, Title: entry.Title, Status: entry.Status,
							}
						}
					}
				}
			}
		}
	}
	if req.GateID == requirementmgmt.GateRange || req.GateID == requirementmgmt.GatePRD || req.GateID == requirementmgmt.GateDesign || req.GateID == requirementmgmt.GateContract {
		loadContent := func(artifact *requirementmgmt.RequirementArtifact) (string, string) {
			if artifact == nil {
				return "", ""
			}
			docID := strings.TrimSpace(artifact.DocID)
			if docID == "" {
				return "", ""
			}
			docUUID, parseErr := util.ParseUUID(docID)
			if parseErr != nil {
				return "", ""
			}
			doc, docErr := h.Queries.GetDoc(r.Context(), db.GetDocParams{ID: docUUID, WorkspaceID: workspaceUUID})
			if docErr != nil {
				return "", ""
			}
			return doc.Content, docID
		}
		if content, docID := loadContent(report.CurrentPRD); docID != "" {
			gateInput.PRDContent = content
			gateInput.PRDDocID = docID
		}
		if content, docID := loadContent(report.CurrentUED); docID != "" {
			gateInput.UEDContent = content
			gateInput.UEDDocID = docID
		}
	}

	question, option, problems := requirementmgmt.ApplyGateDecisionInput(gateInput, req.GateID, req.ItemID, req.OptionID)
	if len(problems) > 0 {
		blocked(problems)
		return
	}
	commentID := ""
	commentText := ""
	if existing, ok := decisions[req.GateID+":"+question.ItemID]; ok && existing.OptionID == option.ID {
		fragment := fmt.Sprintf("pipeline:gate-decision gate=%s item=%s option=%s", req.GateID, question.ItemID, option.ID)
		for _, comment := range comments {
			if strings.Contains(comment.Content, fragment) {
				commentID = util.UUIDToString(comment.ID)
				commentText = comment.Content
				break
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"issueId":     util.UUIDToString(issue.ID),
			"gateId":      req.GateID,
			"itemId":      question.ItemID,
			"optionId":    option.ID,
			"optionLabel": option.Label,
			"question":    question.Question,
			"commentId":   commentID,
			"comment":     commentText,
		})
		return
	}

	content := requirementmgmt.GateDecisionComment(req.GateID, title, question, option)
	created, err := h.Queries.CreateComment(r.Context(), db.CreateCommentParams{
		ID:          dbid.NewV7(),
		IssueID:     issue.ID,
		WorkspaceID: workspaceUUID,
		AuthorType:  "member",
		AuthorID:    userUUID,
		Content:     content,
		Type:        "comment",
	})
	if err != nil {
		slog.Warn("requirement gate decision: create comment failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to record gate decision")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"issueId":     util.UUIDToString(issue.ID),
		"gateId":      req.GateID,
		"itemId":      question.ItemID,
		"optionId":    option.ID,
		"optionLabel": option.Label,
		"question":    question.Question,
		"commentId":   util.UUIDToString(created.ID),
		"comment":     content,
	})
}
