package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/llm"
)

// Relation types stored in issue_relation_link. "weak" is suggestion-only and is
// rejected on write (400 invalid_relation_type).
const (
	issueRelationDuplicate  = "duplicate"
	issueRelationRelated    = "related"
	issueRelationParent     = "parent"
	issueRelationDependency = "dependency"
	issueRelationWeak       = "weak"
)

const issueRelationReasonMaxRunes = 200

var validIssueRelationTypes = []string{issueRelationDuplicate, issueRelationRelated, issueRelationParent, issueRelationDependency}
var validIssueRelationSources = []string{"suggestion", "manual"}

// IssueRelationInput is one relation supplied when creating an issue.
type IssueRelationInput struct {
	IssueID      string `json:"issue_id"`
	RelationType string `json:"relation_type"`
	Reason       string `json:"reason,omitempty"`
	Source       string `json:"source,omitempty"`
}

// IssueRelationTargetResponse is the target issue summary shown on the detail page.
type IssueRelationTargetResponse struct {
	ID             string `json:"id"`
	Identifier     string `json:"identifier"`
	Title          string `json:"title"`
	Status         string `json:"status"`
	StatusCategory string `json:"status_category,omitempty"`
}

// IssueRelationResponse is one stored relation on an issue.
type IssueRelationResponse struct {
	ID            string                      `json:"id"`
	IssueID       string                      `json:"issue_id"`
	Target        IssueRelationTargetResponse `json:"target"`
	RelationType  string                      `json:"relation_type"`
	Reason        string                      `json:"reason"`
	Source        string                      `json:"source"`
	CreatedByType string                      `json:"created_by_type"`
	CreatedByID   string                      `json:"created_by_id"`
	CreatedAt     string                      `json:"created_at"`
}

// IssueRelationSuggestionIssue is the issue summary in a suggestion item.
type IssueRelationSuggestionIssue struct {
	ID             string                        `json:"id"`
	Identifier     string                        `json:"identifier"`
	Title          string                        `json:"title"`
	Status         string                        `json:"status"`
	StatusCategory string                        `json:"status_category,omitempty"`
	Project        *IssueRelationSuggestionRef   `json:"project,omitempty"`
	Assignee       *IssueRelationSuggestionActor `json:"assignee,omitempty"`
	UpdatedAt      string                        `json:"updated_at"`
}

type IssueRelationSuggestionRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type IssueRelationSuggestionActor struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	Name string `json:"name"`
}

type IssueRelationSuggestionItem struct {
	Issue          IssueRelationSuggestionIssue `json:"issue"`
	RelationType   string                       `json:"relation_type"`
	Reason         string                       `json:"reason"`
	HighSimilarity bool                         `json:"high_similarity"`
}

type issueRelationCandidate struct {
	ID                 pgtype.UUID
	Number             int32
	Title              string
	Status             string
	ProjectID          pgtype.UUID
	ProjectTitle       string
	AssigneeType       pgtype.Text
	AssigneeID         pgtype.UUID
	UpdatedAt          pgtype.Timestamptz
	DescriptionExcerpt string
}

func clampRunes(s string, max int) string {
	runes := []rune(strings.TrimSpace(s))
	if len(runes) <= max {
		return string(runes)
	}
	return string(runes[:max])
}

// ListIssueRelations — GET /api/issues/{id}/relations
func (h *Handler) ListIssueRelations(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, uuidToString(issue.WorkspaceID))
	if !ok {
		return
	}
	rows, err := h.Queries.ListIssueRelationsByIssue(r.Context(), db.ListIssueRelationsByIssueParams{
		WorkspaceID: issue.WorkspaceID,
		IssueID:     issue.ID,
	})
	if err != nil {
		slog.Warn("list issue relations failed", append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to list issue relations")
		return
	}
	prefix := h.getIssuePrefix(r.Context(), issue.WorkspaceID)
	resolver := issuestatus.NewResolver(issue.WorkspaceID)
	relations := make([]IssueRelationResponse, 0, len(rows))
	for _, row := range rows {
		if !hidden.CanSeeProject(row.ProjectID) {
			continue
		}
		relations = append(relations, IssueRelationResponse{
			ID:      uuidToString(row.ID),
			IssueID: uuidToString(row.IssueID),
			Target: IssueRelationTargetResponse{
				ID:             uuidToString(row.TargetIssueID),
				Identifier:     prefix + "-" + fmt.Sprint(row.Number),
				Title:          row.Title,
				Status:         row.Status,
				StatusCategory: issuestatus.WireCategory(row.Status, resolver.Category(r.Context(), h.Queries, row.Status)),
			},
			RelationType:  row.RelationType,
			Reason:        row.Reason,
			Source:        row.Source,
			CreatedByType: row.CreatedByType,
			CreatedByID:   uuidToString(row.CreatedByID),
			CreatedAt:     timestampToString(row.CreatedAt),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"relations": relations})
}

// CreateIssueRelation — POST /api/issues/{id}/relations
func (h *Handler) CreateIssueRelation(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var req struct {
		TargetIssueID string `json:"target_issue_id"`
		RelationType  string `json:"relation_type"`
		Reason        string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	relationType := strings.TrimSpace(req.RelationType)
	if relationType == "" {
		relationType = issueRelationRelated
	}
	if !issueRelationContains(validIssueRelationTypes, relationType) {
		writeError(w, http.StatusBadRequest, "invalid_relation_type")
		return
	}
	targetID, ok := parseUUIDOrBadRequest(w, req.TargetIssueID, "target_issue_id")
	if !ok {
		return
	}
	if targetID == issue.ID {
		writeError(w, http.StatusBadRequest, "an issue cannot be related to itself")
		return
	}
	target, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
		ID:          targetID,
		WorkspaceID: issue.WorkspaceID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusBadRequest, "target issue not found in this workspace")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load target issue")
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, uuidToString(issue.WorkspaceID))
	if !ok {
		return
	}
	if !hidden.CanSeeProject(target.ProjectID) {
		writeError(w, http.StatusBadRequest, "target issue not found in this workspace")
		return
	}
	userID := requestUserID(r)
	actorType, actorID := h.resolveActor(r, userID, uuidToString(issue.WorkspaceID))
	reason := clampRunes(req.Reason, issueRelationReasonMaxRunes)

	relation, err := h.createIssueRelation(r.Context(), issue, target, relationType, reason, "manual", actorType, parseUUID(actorID))
	if err != nil {
		writeIssueRelationWriteError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"relation": issueRelationResponse(relation, issue, target, h.getIssuePrefix(r.Context(), issue.WorkspaceID))})
}

// createIssueRelation inserts the relation and mirrors the structural edge for
// parent / dependency relations.
func (h *Handler) createIssueRelation(ctx context.Context, issue, target db.Issue, relationType, reason, source, actorType string, actorID pgtype.UUID) (db.IssueRelationLink, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return db.IssueRelationLink{}, err
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)

	relation, err := qtx.CreateIssueRelation(ctx, db.CreateIssueRelationParams{
		WorkspaceID:   issue.WorkspaceID,
		IssueID:       issue.ID,
		TargetIssueID: target.ID,
		RelationType:  relationType,
		Reason:        reason,
		Source:        source,
		CreatedByType: actorType,
		CreatedByID:   actorID,
	})
	if err != nil {
		return db.IssueRelationLink{}, err
	}
	if relationType == issueRelationParent && !issue.ParentIssueID.Valid {
		if _, err := tx.Exec(ctx, `UPDATE issue SET parent_issue_id=$3, revision=revision+1, updated_at=now()
			WHERE workspace_id=$1 AND id=$2 AND parent_issue_id IS NULL`, issue.WorkspaceID, issue.ID, target.ID); err != nil {
			return db.IssueRelationLink{}, err
		}
	}
	if relationType == issueRelationDependency {
		if err := service.AddIssueBlocker(ctx, qtx, issue.WorkspaceID, issue.ID, target.ID, actorType, actorID); err != nil {
			return db.IssueRelationLink{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return db.IssueRelationLink{}, err
	}
	return relation, nil
}

func issueRelationResponse(relation db.IssueRelationLink, issue, target db.Issue, prefix string) IssueRelationResponse {
	return IssueRelationResponse{
		ID:      uuidToString(relation.ID),
		IssueID: uuidToString(relation.IssueID),
		Target: IssueRelationTargetResponse{
			ID:         uuidToString(target.ID),
			Identifier: prefix + "-" + fmt.Sprint(target.Number),
			Title:      target.Title,
			Status:     target.Status,
		},
		RelationType:  relation.RelationType,
		Reason:        relation.Reason,
		Source:        relation.Source,
		CreatedByType: relation.CreatedByType,
		CreatedByID:   uuidToString(relation.CreatedByID),
		CreatedAt:     timestampToString(relation.CreatedAt),
	}
}

func writeIssueRelationWriteError(w http.ResponseWriter, r *http.Request, err error) {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.ConstraintName == "idx_issue_relation_link_unique" {
		writeErrorCode(w, http.StatusConflict, "issue_relation_exists", "this relation already exists")
		return
	}
	if writeIssueBlockerError(w, err) {
		return
	}
	slog.Warn("issue relation write failed", append(logger.RequestAttrs(r), "error", err)...)
	writeError(w, http.StatusInternalServerError, "failed to write issue relation")
}

// DeleteIssueRelation — DELETE /api/issues/{id}/relations/{relationId}
func (h *Handler) DeleteIssueRelation(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	relationID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "relationId"), "relationId")
	if !ok {
		return
	}
	relation, err := h.Queries.GetIssueRelation(r.Context(), db.GetIssueRelationParams{
		WorkspaceID: issue.WorkspaceID,
		IssueID:     issue.ID,
		ID:          relationID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "issue relation not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue relation")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete issue relation")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)
	if err := qtx.DeleteIssueRelation(r.Context(), db.DeleteIssueRelationParams{
		WorkspaceID: issue.WorkspaceID,
		IssueID:     issue.ID,
		ID:          relationID,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete issue relation")
		return
	}
	// Clear the structural edge the relation mirrored, when no other relation
	// row still points at the same target.
	switch relation.RelationType {
	case issueRelationParent:
		if err := qtx.ClearIssueParentIfMatches(r.Context(), db.ClearIssueParentIfMatchesParams{
			WorkspaceID:   issue.WorkspaceID,
			IssueID:       issue.ID,
			ParentIssueID: relation.TargetIssueID,
		}); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to clear parent relation")
			return
		}
	case issueRelationDependency:
		stillLinked, err := qtx.HasIssueRelation(r.Context(), db.HasIssueRelationParams{
			WorkspaceID:   issue.WorkspaceID,
			IssueID:       issue.ID,
			TargetIssueID: relation.TargetIssueID,
			RelationType:  issueRelationDependency,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to check dependency relation")
			return
		}
		if !stillLinked {
			if err := qtx.RemoveIssueBlocker(r.Context(), db.RemoveIssueBlockerParams{
				WorkspaceID:    issue.WorkspaceID,
				IssueID:        issue.ID,
				BlockerIssueID: relation.TargetIssueID,
			}); err != nil {
				writeError(w, http.StatusInternalServerError, "failed to clear dependency relation")
				return
			}
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete issue relation")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func issueRelationContains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// --- Suggestion endpoint ---

type issueRelationSuggestRequest struct {
	Title          string   `json:"title"`
	Description    string   `json:"description"`
	AttachmentIDs  []string `json:"attachment_ids"`
	ProjectID      *string  `json:"project_id"`
	ParentIssueID  *string  `json:"parent_issue_id"`
	ExcludeIssueID *string  `json:"exclude_issue_id"`
}

// SuggestIssueRelations — POST /api/workspaces/{id}/issue-relation-suggestions
func (h *Handler) SuggestIssueRelations(w http.ResponseWriter, r *http.Request) {
	workspaceID := workspaceIDFromURL(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	if _, ok := requireUserID(w, r); !ok {
		return
	}
	var req issueRelationSuggestRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	title := clampRunes(sanitizeNullBytes(req.Title), 500)
	description := clampRunes(sanitizeNullBytes(req.Description), 4000)
	attachmentIDs, ok := parseUUIDSliceOrBadRequest(w, req.AttachmentIDs, "attachment_ids")
	if !ok {
		return
	}
	if len(attachmentIDs) > 5 {
		attachmentIDs = attachmentIDs[:5]
	}
	if len([]rune(strings.TrimSpace(title))) < 2 && len([]rune(strings.TrimSpace(description))) < 10 && len(attachmentIDs) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"items": []IssueRelationSuggestionItem{}, "degraded": false})
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}
	var projectID, parentIssueID, excludeIssueID pgtype.UUID
	if req.ProjectID != nil && *req.ProjectID != "" {
		projectID, ok = parseUUIDOrBadRequest(w, *req.ProjectID, "project_id")
		if !ok {
			return
		}
	}
	if req.ParentIssueID != nil && *req.ParentIssueID != "" {
		parentIssueID, ok = parseUUIDOrBadRequest(w, *req.ParentIssueID, "parent_issue_id")
		if !ok {
			return
		}
	}
	if req.ExcludeIssueID != nil && *req.ExcludeIssueID != "" {
		excludeIssueID, ok = parseUUIDOrBadRequest(w, *req.ExcludeIssueID, "exclude_issue_id")
		if !ok {
			return
		}
	}
	// Attachment filenames are part of the recall text and the reason.
	var attachmentNames []string
	if len(attachmentIDs) > 0 {
		atts, err := h.Queries.ListAttachmentsByIDs(r.Context(), db.ListAttachmentsByIDsParams{AttachmentIds: attachmentIDs, WorkspaceID: wsUUID})
		if err == nil {
			for _, att := range atts {
				attachmentNames = append(attachmentNames, att.Filename)
			}
		}
	}

	candidates, err := h.collectIssueRelationCandidates(r.Context(), wsUUID, hidden, title, description, attachmentNames, projectID, parentIssueID, excludeIssueID)
	if err != nil {
		slog.Warn("collect issue relation candidates failed", append(logger.RequestAttrs(r), "error", err)...)
		writeJSON(w, http.StatusOK, map[string]any{"items": []IssueRelationSuggestionItem{}, "degraded": true})
		return
	}
	if len(candidates) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"items": []IssueRelationSuggestionItem{}, "degraded": false})
		return
	}
	byID := make(map[string]issueRelationCandidate, len(candidates))
	for _, c := range candidates {
		byID[uuidToString(c.ID)] = c
	}
	degraded := false
	var picks []issueRelationPick
	if h.LLM != nil && h.LLM.Enabled() {
		ctx, cancel := context.WithTimeout(r.Context(), suggestionLLMTimeout)
		picks, err = h.suggestIssueRelationsWithLLM(ctx, title, description, attachmentNames, attachmentIDs, wsUUID, candidates)
		cancel()
		if err != nil {
			slog.Warn("issue relation suggestion LLM failed; using keyword fallback", append(logger.RequestAttrs(r), "error", err)...)
			degraded = true
			picks = nil
		}
	} else {
		degraded = true
	}
	if len(picks) == 0 {
		picks = rankIssueRelationCandidatesByKeywords(title, description, attachmentNames, candidates)
		degraded = true
	}
	picks = rankIssueRelationPicks(picks, byID, projectID)
	items := h.buildIssueRelationSuggestionItems(r.Context(), wsUUID, title, description, attachmentNames, picks, byID)
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "degraded": degraded})
}

const suggestionLLMTimeout = 4 * time.Second
const suggestionMaxCandidates = 40
const suggestionMaxItems = 3

type issueRelationPick struct {
	IssueID        string
	RelationType   string
	Reason         string
	HighSimilarity bool
	order          int
}

func (h *Handler) collectIssueRelationCandidates(ctx context.Context, wsUUID pgtype.UUID, hidden projectaccess.Hidden, title, description string, attachmentNames []string, projectID, parentIssueID, excludeIssueID pgtype.UUID) ([]issueRelationCandidate, error) {
	seen := map[string]bool{}
	out := make([]issueRelationCandidate, 0, suggestionMaxCandidates)
	add := func(id pgtype.UUID, number int32, t, status string, pid pgtype.UUID, projectTitle string, assigneeType pgtype.Text, assigneeID pgtype.UUID, updatedAt pgtype.Timestamptz, desc string) {
		key := uuidToString(id)
		if seen[key] || !hidden.CanSeeProject(pid) {
			return
		}
		seen[key] = true
		out = append(out, issueRelationCandidate{ID: id, Number: number, Title: t, Status: status, ProjectID: pid, ProjectTitle: projectTitle, AssigneeType: assigneeType, AssigneeID: assigneeID, UpdatedAt: updatedAt, DescriptionExcerpt: desc})
	}
	if projectID.Valid {
		rows, err := h.Queries.ListIssueRelationCandidatesByProject(ctx, db.ListIssueRelationCandidatesByProjectParams{WorkspaceID: wsUUID, ProjectID: projectID, ExcludeIssueID: excludeIssueID})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			add(row.ID, row.Number, row.Title, row.Status, row.ProjectID, row.ProjectTitle, row.AssigneeType, row.AssigneeID, row.UpdatedAt, row.DescriptionExcerpt)
		}
	}
	patterns := issueRelationKeywordPatterns(title, description, attachmentNames)
	if len(patterns) > 0 {
		rows, err := h.Queries.ListIssueRelationCandidatesByKeyword(ctx, db.ListIssueRelationCandidatesByKeywordParams{WorkspaceID: wsUUID, ExcludeIssueID: excludeIssueID, Patterns: patterns})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			add(row.ID, row.Number, row.Title, row.Status, row.ProjectID, row.ProjectTitle, row.AssigneeType, row.AssigneeID, row.UpdatedAt, row.DescriptionExcerpt)
		}
	}
	if parentIssueID.Valid {
		rows, err := h.Queries.ListIssueRelationCandidatesByParent(ctx, db.ListIssueRelationCandidatesByParentParams{WorkspaceID: wsUUID, ExcludeIssueID: excludeIssueID, ParentIssueID: parentIssueID})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			add(row.ID, row.Number, row.Title, row.Status, row.ProjectID, row.ProjectTitle, row.AssigneeType, row.AssigneeID, row.UpdatedAt, row.DescriptionExcerpt)
		}
	}
	if len(out) > suggestionMaxCandidates {
		out = out[:suggestionMaxCandidates]
	}
	return out, nil
}

// issueRelationKeywordPatterns extracts ILIKE patterns from the draft text.
func issueRelationKeywordPatterns(title, description string, attachmentNames []string) []string {
	text := title + " " + description + " " + strings.Join(attachmentNames, " ")
	seen := map[string]bool{}
	var patterns []string
	add := func(word string) {
		word = strings.TrimSpace(word)
		if word == "" || seen[word] {
			return
		}
		if len([]rune(word)) < 2 {
			return
		}
		seen[word] = true
		patterns = append(patterns, "%"+escapeIssueRelationLike(word)+"%")
	}
	var current []rune
	flush := func() {
		if len(current) == 0 {
			return
		}
		word := string(current)
		current = current[:0]
		runes := []rune(word)
		ascii := true
		for _, r := range runes {
			if r > unicode.MaxASCII {
				ascii = false
				break
			}
		}
		if ascii {
			if len(runes) >= 3 {
				add(word)
			}
			return
		}
		// CJK: whole term plus 2-rune bigrams for partial matches.
		add(word)
		for i := 0; i+2 <= len(runes) && i < 6; i++ {
			add(string(runes[i : i+2]))
		}
	}
	for _, r := range text {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			current = append(current, unicode.ToLower(r))
		} else {
			flush()
		}
	}
	flush()
	if len(patterns) > 12 {
		patterns = patterns[:12]
	}
	return patterns
}

func escapeIssueRelationLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, "%", `\%`)
	s = strings.ReplaceAll(s, "_", `\_`)
	return s
}

func (h *Handler) suggestIssueRelationsWithLLM(ctx context.Context, title, description string, attachmentNames []string, attachmentIDs []pgtype.UUID, wsUUID pgtype.UUID, candidates []issueRelationCandidate) ([]issueRelationPick, error) {
	system := `You match a draft task against existing tasks. Choose at most 3 candidates from the provided list that may be duplicates, related, parent, dependency or weakly related. Reply with JSON only: {"items":[{"issue_id":"<id>","relation_type":"duplicate|related|parent|dependency|weak","reason":"<one sentence in the same language as the draft, naming the concrete match basis: module, page route, user goal, keywords, attachments, or project>","high_similarity":true|false}]}. Only use issue_id values from the candidates. Never invent facts not present in the candidates. The reason must not be only a similarity percentage. high_similarity may be true only for duplicate.`
	var sb strings.Builder
	sb.WriteString("Draft title: ")
	sb.WriteString(clampRunes(title, 500))
	sb.WriteString("\nDraft description:\n")
	sb.WriteString(clampRunes(description, 2000))
	if len(attachmentNames) > 0 {
		sb.WriteString("\nAttachments: ")
		sb.WriteString(strings.Join(attachmentNames, ", "))
	}
	sb.WriteString("\nCandidates (one JSON per line):\n")
	for _, c := range candidates {
		line, _ := json.Marshal(map[string]any{
			"issue_id":    uuidToString(c.ID),
			"identifier":  fmt.Sprintf("%s-%d", "", c.Number),
			"title":       c.Title,
			"status":      c.Status,
			"project":     c.ProjectTitle,
			"updated_at":  timestampToString(c.UpdatedAt),
			"description": clampRunes(c.DescriptionExcerpt, 300),
		})
		sb.Write(line)
		sb.WriteString("\n")
	}
	var raw string
	var err error
	attachments, attErr := h.loadSuggestionAttachments(ctx, wsUUID, attachmentIDs)
	if attErr == nil && len(attachments) > 0 {
		raw, err = h.LLM.GenerateJSONWithAttachments(ctx, "", system, sb.String(), attachments, 0.1, 1024)
	} else {
		raw, err = h.LLM.GenerateJSON(ctx, "", system, sb.String(), 0.1, 1024)
	}
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Items []struct {
			IssueID        string `json:"issue_id"`
			RelationType   string `json:"relation_type"`
			Reason         string `json:"reason"`
			HighSimilarity bool   `json:"high_similarity"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(extractJSONObject(raw)), &parsed); err != nil {
		return nil, err
	}
	allowed := map[string]bool{}
	for _, c := range candidates {
		allowed[uuidToString(c.ID)] = true
	}
	seen := map[string]bool{}
	picks := make([]issueRelationPick, 0, suggestionMaxItems)
	for i, item := range parsed.Items {
		if !allowed[item.IssueID] || seen[item.IssueID] {
			continue
		}
		relationType := strings.TrimSpace(item.RelationType)
		if relationType != issueRelationWeak && !issueRelationContains(validIssueRelationTypes, relationType) {
			continue
		}
		reason := clampRunes(item.Reason, issueRelationReasonMaxRunes)
		if reason == "" {
			continue
		}
		high := item.HighSimilarity && relationType == issueRelationDuplicate
		seen[item.IssueID] = true
		picks = append(picks, issueRelationPick{IssueID: item.IssueID, RelationType: relationType, Reason: reason, HighSimilarity: high, order: i})
		if len(picks) >= suggestionMaxItems {
			break
		}
	}
	return picks, nil
}

func extractJSONObject(raw string) string {
	raw = strings.TrimSpace(raw)
	if start := strings.Index(raw, "{"); start >= 0 {
		if end := strings.LastIndex(raw, "}"); end > start {
			return raw[start : end+1]
		}
	}
	return raw
}

func (h *Handler) loadSuggestionAttachments(ctx context.Context, wsUUID pgtype.UUID, attachmentIDs []pgtype.UUID) ([]llm.FileAttachment, error) {
	if h.Storage == nil || len(attachmentIDs) == 0 {
		return nil, nil
	}
	var out []llm.FileAttachment
	var total int64
	for _, id := range attachmentIDs {
		att, err := h.Queries.GetAttachment(ctx, db.GetAttachmentParams{ID: id, WorkspaceID: wsUUID})
		if err != nil {
			continue
		}
		if !strings.HasPrefix(att.ContentType, "image/") {
			continue
		}
		if att.SizeBytes > 5<<20 || total+att.SizeBytes > 10<<20 {
			continue
		}
		reader, err := h.Storage.GetReader(ctx, h.Storage.KeyFromURL(att.Url))
		if err != nil {
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(reader, 5<<20))
		reader.Close()
		if readErr != nil || len(data) == 0 {
			continue
		}
		total += int64(len(data))
		out = append(out, llm.FileAttachment{Name: att.Filename, ContentType: att.ContentType, Data: data})
	}
	return out, nil
}

// rankIssueRelationCandidatesByKeywords is the degraded path: character-bigram
// similarity over title/description/attachment names.
func rankIssueRelationCandidatesByKeywords(title, description string, attachmentNames []string, candidates []issueRelationCandidate) []issueRelationPick {
	query := title + " " + description + " " + strings.Join(attachmentNames, " ")
	queryPairs := relationBigrams(query)
	if len(queryPairs) == 0 {
		return nil
	}
	picks := make([]issueRelationPick, 0, suggestionMaxItems)
	for _, c := range candidates {
		otherPairs := relationBigrams(c.Title + " " + c.DescriptionExcerpt)
		common := 0
		for pair := range otherPairs {
			if queryPairs[pair] {
				common++
			}
		}
		if common < 2 {
			continue
		}
		score := 200 * common / (len(queryPairs) + len(otherPairs))
		if score < 25 {
			continue
		}
		relationType := issueRelationWeak
		if score >= 70 {
			relationType = issueRelationDuplicate
		} else if score >= 45 {
			relationType = issueRelationRelated
		}
		reason := fmt.Sprintf("标题或描述关键词相似（共同词元 %d 个）", common)
		picks = append(picks, issueRelationPick{
			IssueID:        uuidToString(c.ID),
			RelationType:   relationType,
			Reason:         reason,
			HighSimilarity: relationType == issueRelationDuplicate,
			order:          len(picks),
		})
	}
	return picks
}

func relationBigrams(text string) map[[2]rune]bool {
	runes := make([]rune, 0, len(text))
	for _, r := range strings.ToLower(text) {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			runes = append(runes, r)
		}
	}
	pairs := map[[2]rune]bool{}
	for i := 1; i < len(runes); i++ {
		pairs[[2]rune{runes[i-1], runes[i]}] = true
	}
	return pairs
}

// rankIssueRelationPicks orders: same project first, then active statuses
// (in progress / in review), then most recently updated, then model order.
func rankIssueRelationPicks(picks []issueRelationPick, byID map[string]issueRelationCandidate, projectID pgtype.UUID) []issueRelationPick {
	activeStatus := func(status string) bool {
		category, ok := issuestatus.CategoryForBehavior(status)
		if !ok {
			return false
		}
		return category == issuestatus.CategoryStarted
	}
	sort.SliceStable(picks, func(i, j int) bool {
		a, b := byID[picks[i].IssueID], byID[picks[j].IssueID]
		aSame := projectID.Valid && a.ProjectID == projectID
		bSame := projectID.Valid && b.ProjectID == projectID
		if aSame != bSame {
			return aSame
		}
		aActive, bActive := activeStatus(a.Status), activeStatus(b.Status)
		if aActive != bActive {
			return aActive
		}
		if a.UpdatedAt.Time.Equal(b.UpdatedAt.Time) {
			return picks[i].order < picks[j].order
		}
		return a.UpdatedAt.Time.After(b.UpdatedAt.Time)
	})
	if len(picks) > suggestionMaxItems {
		picks = picks[:suggestionMaxItems]
	}
	return picks
}

func (h *Handler) buildIssueRelationSuggestionItems(ctx context.Context, wsUUID pgtype.UUID, title, description string, attachmentNames []string, picks []issueRelationPick, byID map[string]issueRelationCandidate) []IssueRelationSuggestionItem {
	prefix := h.getIssuePrefix(ctx, wsUUID)
	resolver := issuestatus.NewResolver(wsUUID)
	// Assignee names: one lookup for every candidate's assignee.
	var userIDs, agentIDs []pgtype.UUID
	for _, p := range picks {
		c := byID[p.IssueID]
		if c.AssigneeType.Valid && c.AssigneeID.Valid {
			if c.AssigneeType.String == "member" {
				userIDs = append(userIDs, c.AssigneeID)
			} else if c.AssigneeType.String == "agent" {
				agentIDs = append(agentIDs, c.AssigneeID)
			}
		}
	}
	names := map[string]string{}
	if len(userIDs) > 0 || len(agentIDs) > 0 {
		rows, err := h.Queries.ListIssueRelationActorNames(ctx, db.ListIssueRelationActorNamesParams{WorkspaceID: wsUUID, UserIds: userIDs, AgentIds: agentIDs})
		if err == nil {
			for _, row := range rows {
				names[uuidToString(row.ID)] = row.Name
			}
		}
	}
	items := make([]IssueRelationSuggestionItem, 0, len(picks))
	for _, p := range picks {
		c, ok := byID[p.IssueID]
		if !ok {
			continue
		}
		item := IssueRelationSuggestionItem{
			Issue: IssueRelationSuggestionIssue{
				ID:             uuidToString(c.ID),
				Identifier:     prefix + "-" + fmt.Sprint(c.Number),
				Title:          c.Title,
				Status:         c.Status,
				StatusCategory: issuestatus.WireCategory(c.Status, resolver.Category(ctx, h.Queries, c.Status)),
				UpdatedAt:      timestampToString(c.UpdatedAt),
			},
			RelationType:   p.RelationType,
			Reason:         p.Reason,
			HighSimilarity: p.HighSimilarity,
		}
		if c.ProjectID.Valid {
			item.Issue.Project = &IssueRelationSuggestionRef{ID: uuidToString(c.ProjectID), Name: c.ProjectTitle}
		}
		if c.AssigneeType.Valid && c.AssigneeID.Valid {
			item.Issue.Assignee = &IssueRelationSuggestionActor{Type: c.AssigneeType.String, ID: uuidToString(c.AssigneeID), Name: names[uuidToString(c.AssigneeID)]}
		}
		items = append(items, item)
	}
	return items
}

// parseCreateIssueRelations validates the relations supplied with POST /api/issues.
// weak is suggestion-only and rejected with 400 invalid_relation_type.
func (h *Handler) parseCreateIssueRelations(w http.ResponseWriter, r *http.Request, wsUUID pgtype.UUID, inputs []IssueRelationInput) ([]service.IssueRelationCreate, bool) {
	if len(inputs) == 0 {
		return nil, true
	}
	if len(inputs) > 10 {
		writeError(w, http.StatusBadRequest, "at most 10 relations per request")
		return nil, false
	}
	hidden, ok := h.requestHiddenProjects(w, r, uuidToString(wsUUID))
	if !ok {
		return nil, false
	}
	out := make([]service.IssueRelationCreate, 0, len(inputs))
	seen := map[string]bool{}
	for _, input := range inputs {
		targetID, ok := parseUUIDOrBadRequest(w, input.IssueID, "relations.issue_id")
		if !ok {
			return nil, false
		}
		relationType := strings.TrimSpace(input.RelationType)
		if relationType == "" {
			relationType = issueRelationRelated
		}
		if !issueRelationContains(validIssueRelationTypes, relationType) {
			writeError(w, http.StatusBadRequest, "invalid_relation_type")
			return nil, false
		}
		source := strings.TrimSpace(input.Source)
		if source == "" {
			source = "manual"
		}
		if !issueRelationContains(validIssueRelationSources, source) {
			writeError(w, http.StatusBadRequest, "invalid_relation_source")
			return nil, false
		}
		target, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{ID: targetID, WorkspaceID: wsUUID})
		if err != nil || !target.ID.Valid || !hidden.CanSeeProject(target.ProjectID) {
			writeError(w, http.StatusBadRequest, "target issue not found in this workspace")
			return nil, false
		}
		key := uuidToString(targetID) + ":" + relationType
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, service.IssueRelationCreate{
			TargetIssueID: targetID,
			RelationType:  relationType,
			Reason:        clampRunes(input.Reason, issueRelationReasonMaxRunes),
			Source:        source,
		})
	}
	return out, true
}
