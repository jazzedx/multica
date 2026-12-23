package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// MULT-159 Epic split: batch-create the human-confirmed L1 child issues of an
// L0 requirement. This handler is a thin adapter: the split validation and
// rendered child description / split package comment live in the
// requirementmgmt custom package. Repeat clicks are idempotent by matching
// existing children on the trimmed title key.

type requirementSplitChildrenRequest struct {
	IssueID    string                               `json:"issueId"`
	Children   []requirementmgmt.SplitChildProposal `json:"children"`
	EnterGate2 bool                                 `json:"enterGate2"`
	Scope      []string                             `json:"scope,omitempty"`
	Exclusions []string                             `json:"exclusions,omitempty"`
}

type splitChildResult struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

func (h *Handler) RequirementSplitChildren(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	userUUID, ok := parseUUIDOrBadRequest(w, userID, "user id")
	if !ok {
		return
	}
	workspaceID := h.resolveWorkspaceID(r)
	workspaceUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if _, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID: userUUID, WorkspaceID: workspaceUUID,
	}); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
			return
		}
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return
	}

	var req requirementSplitChildrenRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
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

	if issues := requirementmgmt.SplitChildProposalIssues(req.Children); len(issues) > 0 {
		problems := make([]string, 0, len(issues))
		for _, issue := range issues {
			problems = append(problems, issue.Message)
		}
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "requirement_split_blocked",
			"error":    strings.Join(problems, "；"),
			"problems": problems,
			"issues":   issues,
		})
		return
	}

	allLabels, err := h.Queries.ListLabels(r.Context(), db.ListLabelsParams{
		WorkspaceID: workspaceUUID, ResourceType: "issue",
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workspace labels")
		return
	}
	var requirementLabelID pgtype.UUID
	for _, label := range allLabels {
		if strings.TrimSpace(label.Name) == requirementmgmt.RequirementLabelName {
			requirementLabelID = label.ID
			break
		}
	}
	if !requirementLabelID.Valid {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "requirement_split_blocked",
			"error":    "工作区缺少「需求」标签",
			"problems": []string{"工作区缺少「需求」标签，无法创建 L1 子 Issue"},
		})
		return
	}

	definitions, err := h.Queries.ListIssueProperties(r.Context(), db.ListIssuePropertiesParams{
		WorkspaceID: workspaceUUID, IncludeArchived: false,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load workspace properties")
		return
	}
	levelDef := findProperty(definitions, requirementmgmt.RequirementLevelPropertyName)
	if levelDef == nil {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "requirement_split_blocked",
			"error":    "工作区缺少「需求层级」属性",
			"problems": []string{"工作区缺少「需求层级」属性，无法标注 L1"},
		})
		return
	}
	_, levelOptionByName := propertyOptions(levelDef.Config)
	levelOptionID, ok := levelOptionByName[requirementmgmt.RequirementLevelLabel(requirementmgmt.LevelFeatureStory)]
	if !ok || strings.TrimSpace(levelOptionID) == "" {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "requirement_split_blocked",
			"error":    "「需求层级」属性缺少 L1 Feature/Story 选项",
			"problems": []string{"「需求层级」属性缺少 L1 Feature/Story 选项，无法标注 L1"},
		})
		return
	}
	baseProperties := map[pgtype.UUID]json.RawMessage{}
	if encoded, marshalErr := json.Marshal(levelOptionID); marshalErr == nil {
		baseProperties[levelDef.ID] = encoded
	}
	if typeDef := findProperty(definitions, requirementmgmt.PropertyTypeName); typeDef != nil {
		_, idByName := propertyOptions(typeDef.Config)
		if optionID, found := idByName["需求"]; found && optionID != "" {
			if encoded, marshalErr := json.Marshal(optionID); marshalErr == nil {
				baseProperties[typeDef.ID] = encoded
			}
		}
	}
	parentType, _ := requirementTypeOf(issue, definitions)
	if typeDef := findProperty(definitions, requirementmgmt.RequirementTypePropertyName); typeDef != nil {
		_, idByName := propertyOptions(typeDef.Config)
		if optionID, found := idByName[parentType]; found && optionID != "" {
			if encoded, marshalErr := json.Marshal(optionID); marshalErr == nil {
				baseProperties[typeDef.ID] = encoded
			}
		}
	}

	comments, err := h.Queries.ListCommentsForIssue(r.Context(), db.ListCommentsForIssueParams{
		IssueID: issue.ID, WorkspaceID: workspaceUUID, Limit: 500,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue timeline")
		return
	}
	hasSplitComment := false
	for _, comment := range comments {
		if strings.Contains(comment.Content, "<!-- analysis:split ") && strings.Contains(comment.Content, "confirmed=true") {
			hasSplitComment = true
			break
		}
	}

	children, err := h.Queries.ListChildIssues(r.Context(), issue.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load requirement children")
		return
	}
	existingByKey := map[string]db.Issue{}
	for _, child := range children {
		existingByKey[requirementmgmt.SplitChildrenIdempotencyKey(child.Title)] = child
	}

	prefix := h.getIssuePrefix(r.Context(), workspaceUUID)
	parentRef := fmt.Sprintf("%s-%d", prefix, issue.Number)
	created := make([]splitChildResult, 0, len(req.Children))
	existing := make([]splitChildResult, 0, len(children))
	creatorType, actualCreatorID := h.resolveActor(r, userID, workspaceID)
	for _, proposal := range req.Children {
		title := strings.TrimSpace(proposal.Title)
		key := requirementmgmt.SplitChildrenIdempotencyKey(title)
		if child, found := existingByKey[key]; found {
			existing = append(existing, splitChildResult{
				ID: util.UUIDToString(child.ID), Title: child.Title, Status: child.Status,
			})
			continue
		}
		status := "backlog"
		if req.EnterGate2 {
			status = requirementmgmt.GateRange
		}
		description := requirementmgmt.SplitChildDescription(parentRef, proposal)
		res, createErr := h.IssueService.Create(r.Context(), service.IssueCreateParams{
			WorkspaceID:   workspaceUUID,
			Title:         title,
			Description:   pgtype.Text{String: description, Valid: true},
			Status:        status,
			Priority:      "none",
			CreatorType:   creatorType,
			CreatorID:     parseUUID(actualCreatorID),
			ParentIssueID: issue.ID,
			ProjectID:     issue.ProjectID,
			LabelIDs:      []pgtype.UUID{requirementLabelID},
			Properties:    baseProperties,
		}, service.IssueCreateOpts{ActorID: actualCreatorID})
		if createErr != nil {
			if writeIfFieldTooLong(w, createErr) {
				return
			}
			if writeIssueCreatePropertyError(w, createErr) {
				return
			}
			slog.Warn("requirement split child create failed", append(logger.RequestAttrs(r), "error", createErr)...)
			writeJSON(w, http.StatusInternalServerError, map[string]any{
				"code":     "requirement_split_partial",
				"error":    "创建 L1 子 Issue 失败，可直接重试（已创建的不会重复）",
				"created":  created,
				"existing": existing,
			})
			return
		}
		existingByKey[key] = res.Issue
		created = append(created, splitChildResult{
			ID: util.UUIDToString(res.Issue.ID), Title: res.Issue.Title, Status: res.Issue.Status,
		})
	}

	if !hasSplitComment {
		content := requirementmgmt.SplitPackageComment(parentRef, req.Scope, req.Exclusions, req.Children)
		if _, commentErr := h.Queries.CreateComment(r.Context(), db.CreateCommentParams{
			ID:          dbid.NewV7(),
			IssueID:     issue.ID,
			WorkspaceID: workspaceUUID,
			AuthorType:  "member",
			AuthorID:    userUUID,
			Content:     content,
			Type:        "comment",
		}); commentErr != nil {
			slog.Warn("requirement split: create package comment failed", append(logger.RequestAttrs(r), "error", commentErr)...)
			writeJSON(w, http.StatusInternalServerError, map[string]any{
				"code":     "requirement_split_comment_failed",
				"error":    "L1 子 Issue 已创建，但拆分清单确认记录写入失败，请重试",
				"created":  created,
				"existing": existing,
			})
			return
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"issueId":  util.UUIDToString(issue.ID),
		"created":  created,
		"existing": existing,
		"problems": []string{},
	})
}
