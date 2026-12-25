package handler

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	maxGraphIssues = 32
	maxGraphEvents = 128
)

type collaborationEventsResponse struct {
	Timelines  map[string][]TimelineEntry `json:"timelines"`
	Individual []string                   `json:"individual"`
}

// ListCollaborationEvents is the small subset of the timeline consumed by the
// relationship, squad and task diagrams. It is a human-only, member-scoped read.
func (h *Handler) ListCollaborationEvents(w http.ResponseWriter, r *http.Request) {
	workspaceID := chi.URLParam(r, "id")
	ws, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if _, ok = h.requireWorkspaceMember(w, r, workspaceID, "workspace not found"); !ok {
		return
	}
	ids := strings.Split(r.URL.Query().Get("issues"), ",")
	if len(ids) > maxGraphIssues {
		writeError(w, http.StatusBadRequest, "too many issues")
		return
	}
	p := db.ListCollaborationEventsParams{WorkspaceID: ws, EventLimit: maxGraphEvents + 1}
	for _, raw := range ids {
		id, valid := parseUUIDOrBadRequest(w, raw, "issue id")
		if !valid {
			return
		}
		p.IssueIds = append(p.IssueIds, id)
	}
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}
	p.HiddenProjectIds = hidden.Param()
	rows, err := h.Queries.ListCollaborationEvents(r.Context(), p)
	if err != nil {
		if !writeQueryCancellation(w, r, err) {
			writeError(w, http.StatusInternalServerError, "failed to read events")
		}
		return
	}
	// An inaccessible issue must have the same response as an unknown ID.
	// For visible issues, apply the same reference filtering as ListTimeline.
	actions := make([]string, len(rows))
	details := make([][]byte, len(rows))
	for i, row := range rows {
		actions[i], details[i] = row.Action, row.Details
	}
	if err = h.redactHiddenActivityRefs(r, hidden, actions, details); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to read event references")
		return
	}
	out := collaborationEventsResponse{Timelines: map[string][]TimelineEntry{}, Individual: []string{}}
	var skipped pgtype.UUID
	for i, row := range rows {
		if row.IssueID == skipped {
			continue
		}
		issue := uuidToString(row.IssueID)
		entries, found := out.Timelines[issue]
		if row.Oversized || len(entries) >= maxGraphEvents {
			// Rows are ordered by issue. Never mix a partial batch with a full retry.
			skipped = row.IssueID
			delete(out.Timelines, issue)
			out.Individual = append(out.Individual, issue)
			continue
		}
		if !found {
			entries = []TimelineEntry{}
		}
		if !row.EventID.Valid {
			out.Timelines[issue] = entries
			continue
		}
		entry := TimelineEntry{ID: uuidToString(row.EventID), ActorType: row.ActorType, ActorID: uuidToString(row.ActorID), CreatedAt: timestampToString(row.CreatedAt)}
		if row.Action != "" {
			entry.Type = "activity"
			entry.Action = &row.Action
			entry.Details = details[i]
		} else {
			entry.Type = "comment"
			entry.CommentType = &entry.Type
			entry.Content = &row.Content
			entry.SourceTaskID = uuidToPtr(row.SourceTaskID)
		}
		out.Timelines[issue] = append(entries, entry)
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, out)
}
