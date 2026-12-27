package handler

import (
	"encoding/json"
	"errors"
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

// MULT-150 P3 AI-first entry and gate precheck endpoints. They are thin
// adapters: membership/issue loading lives here, every decision rule and
// model-free precheck calculation delegates to the requirementmgmt custom
// package. None of these endpoints approves a gate: gate approvals still go
// through the member-only /api/requirements/gate handler.

func (h *Handler) p3AIStatus() requirementmgmt.AIStatus {
	return requirementmgmt.AIStatusFromConfigured(h.LLM != nil && h.LLM.Enabled())
}

func (h *Handler) p3RequireMember(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return "", "", false
	}
	workspaceID := h.resolveWorkspaceID(r)
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return "", "", false
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return "", "", false
	}
	if _, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID: userUUID, WorkspaceID: workspaceUUID,
	}); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			slog.Warn("requirement p3: membership lookup failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
			return "", "", false
		}
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return "", "", false
	}
	return userID, workspaceID, true
}

type channelRouteRequest struct {
	Text     string                          `json:"text"`
	Signals  *requirementmgmt.ChannelSignals `json:"signals"`
	Override string                          `json:"override"`
	Actor    string                          `json:"actor"`
}

// RequirementChannelRoute exposes the four-signal AI router and one human
// override. When the AI layer is not configured it returns the explicit
// degraded state instead of a channel conclusion.
func (h *Handler) RequirementChannelRoute(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := h.p3RequireMember(w, r); !ok {
		return
	}
	var req channelRouteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	signals := requirementmgmt.ExtractChannelSignals(req.Text)
	if req.Signals != nil {
		signals = *req.Signals
	}
	status := h.p3AIStatus()
	decision := requirementmgmt.RouteChannel(signals, status)
	problems := []string{}
	if strings.TrimSpace(req.Override) != "" {
		decision, problems = requirementmgmt.ApplyChannelOverride(decision, req.Override, req.Actor)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"available":      decision.Available,
		"degraded":       decision.Degraded,
		"reason":         decision.Reason,
		"retryable":      decision.Retryable,
		"decision":       decision,
		"overrideErrors": problems,
	})
}

type intakeDraftRequest struct {
	requirementmgmt.IntakeInput
}

// RequirementIntakeDraft turns natural-language input into a structured L0 +
// Story draft with missing fields marked 待确认 and a routing/project/label
// choice. It never creates an issue itself.
func (h *Handler) RequirementIntakeDraft(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := h.p3RequireMember(w, r); !ok {
		return
	}
	var req intakeDraftRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	status := h.p3AIStatus()
	result := requirementmgmt.GenerateIntakeDraft(req.IntakeInput, status)
	writeJSON(w, http.StatusOK, map[string]any{
		"available": result.Available,
		"degraded":  result.Degraded,
		"reason":    result.Reason,
		"retryable": result.Retryable,
		"draft":     result,
	})
}

type intakeClarifyRequest struct {
	Draft requirementmgmt.IntakeDraftResult `json:"draft"`
	Field string                            `json:"field"`
	Value string                            `json:"value"`
}

// RequirementIntakeClarify applies one clarification answer to a draft and
// returns the refreshed draft/pending list. Degraded drafts are rejected.
func (h *Handler) RequirementIntakeClarify(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := h.p3RequireMember(w, r); !ok {
		return
	}
	var req intakeClarifyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !req.Draft.Available {
		writeJSON(w, http.StatusOK, map[string]any{
			"available": false,
			"degraded":  true,
			"reason":    req.Draft.Reason,
			"problems":  []string{"AI 入口处于降级态，不能补充草稿"},
			"draft":     req.Draft,
		})
		return
	}
	updated, problems := requirementmgmt.ApplyIntakeClarification(req.Draft, requirementmgmt.IntakeClarification{
		Field: req.Field,
		Value: req.Value,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"available": updated.Available,
		"degraded":  updated.Degraded,
		"reason":    updated.Reason,
		"problems":  problems,
		"draft":     updated,
		"markdown":  requirementmgmt.IntakeDraftMarkdown(updated),
	})
}

type gatePrecheckRequest struct {
	IssueID             string                                    `json:"issueId"`
	GateID              string                                    `json:"gateId"`
	ArchitectureChanged bool                                      `json:"architectureChanged"`
	Disputed            []string                                  `json:"disputed"`
	Risks               []string                                  `json:"risks"`
	Clarification       *requirementmgmt.GateClarificationRequest `json:"clarification"`
}

func p3ArtifactKind(kind, title string) string {
	value := strings.ToLower(strings.TrimSpace(kind))
	switch value {
	case "prd", "ued", "contract", "adr", "data_model", "architecture", "4a", "arch":
		return value
	}
	text := strings.ToUpper(title)
	switch {
	case strings.Contains(text, "PRD"):
		return "prd"
	case strings.Contains(text, "UED"), strings.Contains(text, "交互"), strings.Contains(text, "设计"):
		return "ued"
	case strings.Contains(text, "契约"), strings.Contains(text, "ADR"), strings.Contains(text, "数据模型"), strings.Contains(text, "API"):
		return "contract"
	case strings.Contains(text, "4A"), strings.Contains(text, "架构"):
		return "architecture"
	}
	return ""
}

// RequirementGatePrecheck returns the AI DoR precheck report for one gate
// (pass/missing/risk + evidence links) and the exception-only sign-off list.
// It never approves the gate; an optional clarification refreshes the report
// and returns the updated description for persistence.
func (h *Handler) RequirementGatePrecheck(w http.ResponseWriter, r *http.Request) {
	userID, workspaceID, ok := h.p3RequireMember(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	var req gatePrecheckRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	issueUUID, ok := parseUUIDOrBadRequest(w, req.IssueID, "issueId")
	if !ok {
		return
	}
	workspaceUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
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
	definitions, err := h.Queries.ListIssueProperties(r.Context(), db.ListIssuePropertiesParams{
		WorkspaceID: workspaceUUID, IncludeArchived: true,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load requirement properties")
		return
	}
	requirementType, _ := requirementTypeOf(issue, definitions)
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

	gateID := strings.TrimSpace(req.GateID)
	if len(req.Disputed) > 0 && gateID != "" {
		existing := map[string]bool{}
		for _, dispute := range requirementmgmt.ReadGateDisputes(contents) {
			existing[dispute.GateID+":"+dispute.ItemID] = true
		}
		for _, raw := range req.Disputed {
			text := strings.TrimSpace(raw)
			if text == "" {
				continue
			}
			itemID := requirementmgmt.GateDisputedItemID(gateID, text)
			key := gateID + ":" + itemID
			if existing[key] {
				continue
			}
			content := requirementmgmt.GateDisputedComment(gateID, text)
			if _, createErr := h.Queries.CreateComment(r.Context(), db.CreateCommentParams{
				ID:          dbid.NewV7(),
				IssueID:     issue.ID,
				WorkspaceID: workspaceUUID,
				AuthorType:  "member",
				AuthorID:    userUUID,
				Content:     content,
				Type:        "comment",
			}); createErr != nil {
				slog.Warn("requirement precheck: record disputed item failed", append(logger.RequestAttrs(r), "error", createErr)...)
				writeError(w, http.StatusInternalServerError, "failed to record disputed precheck item")
				return
			}
			existing[key] = true
			contents = append(contents, content)
		}
	}

	children, err := h.Queries.ListChildIssues(r.Context(), issue.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load requirement children")
		return
	}
	precheckChildren := make([]requirementmgmt.PrecheckChild, 0, len(children))
	tasks := []requirementmgmt.TaskCardTrace{}
	for _, child := range children {
		precheckChildren = append(precheckChildren, requirementmgmt.PrecheckChild{
			ID:          util.UUIDToString(child.ID),
			Title:       child.Title,
			Level:       requirementLevelOf(child, definitions),
			Description: child.Description.String,
		})
		grandchildren, childErr := h.Queries.ListChildIssues(r.Context(), child.ID)
		if childErr != nil {
			continue
		}
		for _, task := range grandchildren {
			tasks = append(tasks, requirementmgmt.ParseTaskCardTrace(
				util.UUIDToString(task.ID), task.Title, task.Description.String,
			))
		}
	}

	input := requirementmgmt.GatePrecheckInput{
		RequirementType:     requirementType,
		GateID:              gateID,
		Description:         issue.Description.String,
		Comments:            contents,
		ApprovedGates:       approved,
		Children:            precheckChildren,
		Tasks:               tasks,
		Artifacts:           artifacts,
		ArchitectureChanged: req.ArchitectureChanged,
		Disputed:            req.Disputed,
		Risks:               req.Risks,
		KnowledgeStatus:     map[string]string{},
		KnowledgeEntries:    map[string]requirementmgmt.GateKnowledgeEntry{},
		Decisions:           requirementmgmt.ReadGateDecisions(contents),
	}
	loadedDocs := map[string]*db.Doc{}
	for _, artifact := range artifacts {
		kind := p3ArtifactKind(artifact.Kind, artifact.Title)
		docID := strings.TrimSpace(artifact.DocID)
		if kind == "" || docID == "" {
			continue
		}
		docUUID, parseErr := util.ParseUUID(docID)
		if parseErr != nil {
			continue
		}
		doc, docErr := h.Queries.GetDoc(r.Context(), db.GetDocParams{ID: docUUID, WorkspaceID: workspaceUUID})
		if docErr != nil {
			continue
		}
		copied := doc
		loadedDocs[kind] = &copied
		switch kind {
		case "prd":
			input.PRDContent = doc.Content
			input.PRDDocID = docID
			input.PRDRevision = doc.Revision
		case "ued":
			input.UEDContent = doc.Content
			input.UEDDocID = docID
			input.UEDRevision = doc.Revision
		case "contract", "adr", "data_model":
			input.ContractContent = doc.Content
			input.ContractDocID = docID
		case "architecture", "4a", "arch":
			input.ArchitectureContent = doc.Content
			input.ArchitectureDocID = docID
		}
	}
	// An explicit PRD artifact may not have been the last loaded doc; prefer
	// the first registered PRD/UED/contract doc ids for evidence links.
	for _, artifact := range artifacts {
		kind := p3ArtifactKind(artifact.Kind, artifact.Title)
		docID := strings.TrimSpace(artifact.DocID)
		if kind == "" || docID == "" {
			continue
		}
		switch kind {
		case "prd":
			if input.PRDDocID == "" {
				input.PRDDocID = docID
			}
		case "ued":
			if input.UEDDocID == "" {
				input.UEDDocID = docID
			}
		case "contract", "adr", "data_model":
			if input.ContractDocID == "" {
				input.ContractDocID = docID
			}
		case "architecture", "4a", "arch":
			if input.ArchitectureDocID == "" {
				input.ArchitectureDocID = docID
			}
		}
	}
	if issue.ProjectID.Valid {
		if project, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
			ID: issue.ProjectID, WorkspaceID: workspaceUUID,
		}); err == nil {
			if catalog, err := knowledgebase.LoadCatalog(r.Context(), h.Queries, workspaceUUID, util.UUIDToString(issue.ProjectID), project.Title); err == nil && catalog != nil {
				for _, category := range catalog.Knowledge {
					for _, entry := range category.Entries {
						upper := strings.ToUpper(strings.TrimSpace(entry.ID))
						input.KnowledgeStatus[upper] = entry.Status
						if upper != "" {
							input.KnowledgeEntries[upper] = requirementmgmt.GateKnowledgeEntry{
								ID: entry.ID, Title: entry.Title, Status: entry.Status,
							}
						}
					}
				}
				for _, material := range catalog.Materials {
					if id := strings.ToUpper(strings.TrimSpace(material.MaterialID)); id != "" {
						input.MaterialIDs = append(input.MaterialIDs, id)
					}
				}
			}
		}
	}

	clarificationProblems := []string{}
	if req.Clarification != nil {
		updated, problems := requirementmgmt.ApplyGateClarification(input, *req.Clarification)
		clarificationProblems = problems
		if len(problems) == 0 {
			input = updated
		}
	}
	status := h.p3AIStatus()
	report := requirementmgmt.BuildGatePrecheck(input, status)
	writeJSON(w, http.StatusOK, map[string]any{
		"available":             report.Available,
		"degraded":              report.Degraded,
		"reason":                report.Reason,
		"retryable":             report.Retryable,
		"report":                report,
		"clarificationProblems": clarificationProblems,
		"description":           input.Description,
	})
}

type returnReasonRequest struct {
	IssueID       string `json:"issueId"`
	RequirementID string `json:"requirementId"`
	GateID        string `json:"gateId"`
	Note          string `json:"note"`
}

// RequirementReturnReason persists a structured return reason comment with
// missing categories, so returns are queryable and feed gate metrics.
func (h *Handler) RequirementReturnReason(w http.ResponseWriter, r *http.Request) {
	userID, _, ok := h.p3RequireMember(w, r)
	if !ok {
		return
	}
	var req returnReasonRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	workspaceID := h.resolveWorkspaceID(r)
	workspaceUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	issueUUID, ok := parseUUIDOrBadRequest(w, req.IssueID, "issueId")
	if !ok {
		return
	}
	if !requirementmgmt.ValidGateID(req.GateID) {
		writeError(w, http.StatusBadRequest, "unknown gateId")
		return
	}
	note := strings.TrimSpace(req.Note)
	if note == "" {
		writeError(w, http.StatusBadRequest, "note is required")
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
	requirementID := strings.TrimSpace(req.RequirementID)
	if requirementID == "" {
		requirementID = util.UUIDToString(issue.ID)
	}
	content := requirementmgmt.StructuredReturnComment(requirementID, req.GateID, note)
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
		slog.Warn("requirement return reason: create comment failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to record return reason")
		return
	}
	records := requirementmgmt.ParseReturnReasonRecords([]string{content})
	record := requirementmgmt.ReturnReasonRecord{}
	if len(records) > 0 {
		record = records[0]
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"commentId": util.UUIDToString(created.ID),
		"comment":   content,
		"record":    record,
	})
}

// RequirementGateMetrics returns gate duration, return rate and missing
// category distribution derived from the issue timeline.
func (h *Handler) RequirementGateMetrics(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := h.p3RequireMember(w, r); !ok {
		return
	}
	issueID := strings.TrimSpace(r.URL.Query().Get("issueId"))
	issueUUID, ok := parseUUIDOrBadRequest(w, issueID, "issueId")
	if !ok {
		return
	}
	workspaceID := h.resolveWorkspaceID(r)
	workspaceUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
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
	comments, err := h.Queries.ListCommentsForIssue(r.Context(), db.ListCommentsForIssueParams{
		IssueID: issue.ID, WorkspaceID: workspaceUUID, Limit: 500,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue timeline")
		return
	}
	events := make([]requirementmgmt.TimelineEvent, 0, len(comments))
	for _, comment := range comments {
		events = append(events, requirementmgmt.TimelineEvent{
			Content:   comment.Content,
			CreatedAt: comment.CreatedAt.Time,
		})
	}
	report := requirementmgmt.BuildGateMetrics(util.UUIDToString(issue.ID), events)
	writeJSON(w, http.StatusOK, map[string]any{
		"metrics": report,
		"summary": report.FormatSummary(),
	})
}
