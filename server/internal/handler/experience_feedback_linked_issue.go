package handler

import (
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// ExperienceFeedbackLinkedIssueDetail is the read-only view of a task linked
// to a feedback item, for viewers outside the hub workspace (VTX-452). It
// carries what the task says without any handle to change it.
type ExperienceFeedbackLinkedIssueDetail struct {
	ID             string          `json:"id"`
	Identifier     string          `json:"identifier"`
	Title          string          `json:"title"`
	Description    string          `json:"description"`
	Status         string          `json:"status"`
	StatusCategory string          `json:"status_category"`
	StatusName     string          `json:"status_name,omitempty"`
	Priority       string          `json:"priority"`
	AssigneeType   string          `json:"assignee_type,omitempty"`
	AssigneeID     string          `json:"assignee_id,omitempty"`
	AssigneeName   string          `json:"assignee_name,omitempty"`
	CreatorType    string          `json:"creator_type,omitempty"`
	CreatorID      string          `json:"creator_id,omitempty"`
	CreatorName    string          `json:"creator_name,omitempty"`
	StartDate      string          `json:"start_date,omitempty"`
	DueDate        string          `json:"due_date,omitempty"`
	CreatedAt      string          `json:"created_at"`
	UpdatedAt      string          `json:"updated_at"`
	Labels         []LabelResponse `json:"labels"`
	// Attachments are the files on the task description, so inline images and
	// file cards render without granting access to the hub workspace.
	Attachments []AttachmentResponse `json:"attachments"`
	// Activity is the task's read-only timeline (comments and system events),
	// oldest first, so a viewer outside the hub can follow the work.
	Activity    []TimelineEntry   `json:"activity"`
	ActorNames  map[string]string `json:"actor_names,omitempty"`
	StatusNames map[string]string `json:"status_names,omitempty"`
	ReadOnly    bool              `json:"read_only"`
}

func feedbackActorName(r *http.Request, names map[feedbackActorRef]string, kind string, id pgtype.UUID) string {
	if kind == "" || !id.Valid {
		return ""
	}
	return names[feedbackActorRef{kind, id}]
}

// GetExperienceFeedbackLinkedIssue serves one task linked to a feedback item
// to a viewer outside the hub, without granting access to the hub workspace.
// The viewer must be a member of the request workspace and able to see the
// feedback; the task must be one of its links and visible to the viewer (a
// private project of the hub still hides it).
func (h *Handler) GetExperienceFeedbackLinkedIssue(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	if _, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found"); !ok {
		return
	}
	viewerUserID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	acc, ok := h.requireExperienceFeedbackAccess(w, r, wsUUID, viewerUserID)
	if !ok {
		return
	}
	ref := chi.URLParam(r, "ref")
	row, ok := h.loadExperienceFeedbackForMember(w, r, acc.storageWS, ref)
	if !ok {
		return
	}
	if !acc.canSee(row) {
		writeError(w, http.StatusNotFound, "feedback not found")
		return
	}
	issueID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "issueId"), "issue_id")
	if !ok {
		return
	}
	if !slices.Contains(feedbackLinkIDs(row), issueID) {
		writeError(w, http.StatusNotFound, "issue not found")
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, uuidToString(acc.storageWS))
	if !ok {
		return
	}
	issue, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
		ID:          issueID,
		WorkspaceID: acc.storageWS,
	})
	if err != nil {
		writeError(w, http.StatusNotFound, "issue not found")
		return
	}
	if !hidden.CanSeeProject(issue.ProjectID) {
		writeError(w, http.StatusNotFound, "issue not found")
		return
	}
	ws, err := h.Queries.GetWorkspace(r.Context(), acc.storageWS)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return
	}
	prefix := IssuePrefixForWorkspace(ws)
	if prefix == "" {
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return
	}
	names := h.feedbackActorNames(r, []feedbackActorRef{
		{issue.AssigneeType.String, issue.AssigneeID},
		{issue.CreatorType, issue.CreatorID},
	})
	resolver := issuestatus.NewResolver(acc.storageWS)
	labels := h.labelsByIssue(r.Context(), acc.storageWS, []pgtype.UUID{issue.ID})[uuidToString(issue.ID)]
	if labels == nil {
		labels = []LabelResponse{}
	}
	activity, activityActorNames, activityStatusNames, ok := h.linkedIssueActivity(r, issue, hidden, resolver)
	if !ok {
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return
	}
	attachments := []AttachmentResponse{}
	issueAttachments, err := h.Queries.ListSourceContextIssueAttachments(r.Context(), db.ListSourceContextIssueAttachmentsParams{
		WorkspaceID: acc.storageWS,
		IssueID:     issue.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load issue")
		return
	}
	for _, a := range issueAttachments {
		attachments = append(attachments, h.attachmentToResponse(a, attachmentURLModeSigned))
	}
	detail := ExperienceFeedbackLinkedIssueDetail{
		ID:             uuidToString(issue.ID),
		Identifier:     prefix + "-" + strconv.Itoa(int(issue.Number)),
		Title:          issue.Title,
		Description:    issue.Description.String,
		Status:         issue.Status,
		StatusCategory: issuestatus.WireCategory(issue.Status, resolver.Category(r.Context(), h.Queries, issue.Status)),
		StatusName:     resolver.Name(r.Context(), h.Queries, issue.Status),
		Priority:       issue.Priority,
		AssigneeType:   issue.AssigneeType.String,
		AssigneeID:     uuidToString(issue.AssigneeID),
		AssigneeName:   feedbackActorName(r, names, issue.AssigneeType.String, issue.AssigneeID),
		CreatorType:    issue.CreatorType,
		CreatorID:      uuidToString(issue.CreatorID),
		CreatorName:    feedbackActorName(r, names, issue.CreatorType, issue.CreatorID),
		StartDate:      stringValue(dateToPtr(issue.StartDate)),
		DueDate:        stringValue(dateToPtr(issue.DueDate)),
		CreatedAt:      timestampToString(issue.CreatedAt),
		UpdatedAt:      timestampToString(issue.UpdatedAt),
		Labels:         labels,
		Attachments:    attachments,
		Activity:       activity,
		ActorNames:     activityActorNames,
		StatusNames:    activityStatusNames,
		ReadOnly:       true,
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, detail)
}

// linkedIssueActivity builds the read-only timeline of a linked task for a
// viewer outside the hub: the newest comments and activities, redacted like
// the issue timeline, plus the display names its text needs.
func (h *Handler) linkedIssueActivity(
	r *http.Request,
	issue db.Issue,
	hidden projectaccess.Hidden,
	resolver *issuestatus.Resolver,
) ([]TimelineEntry, map[string]string, map[string]string, bool) {
	ctx := r.Context()
	comments, err := h.Queries.ListCommentsForIssue(ctx, db.ListCommentsForIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: issue.WorkspaceID,
		Limit:       timelineProbeLimit(),
	})
	if err != nil {
		return nil, nil, nil, false
	}
	activities, err := h.Queries.ListActivitiesForIssue(ctx, db.ListActivitiesForIssueParams{
		IssueID: issue.ID,
		Limit:   timelineProbeLimit(),
	})
	if err != nil {
		return nil, nil, nil, false
	}
	comments, _ = takeNewest(comments)
	activities, _ = takeNewest(activities)
	actions := make([]string, len(activities))
	details := make([][]byte, len(activities))
	for i, a := range activities {
		actions[i], details[i] = a.Action, a.Details
	}
	if err := h.redactHiddenActivityRefs(r, hidden, actions, details); err != nil {
		return nil, nil, nil, false
	}
	for i := range activities {
		activities[i].Details = details[i]
	}
	entries := h.mergeTimeline(r, comments, activities, true)
	if entries == nil {
		entries = []TimelineEntry{}
	}

	seen := map[feedbackActorRef]bool{}
	refs := make([]feedbackActorRef, 0)
	addRef := func(kind, id string) {
		if kind == "" || id == "" {
			return
		}
		u, err := util.ParseUUID(id)
		if err != nil {
			return
		}
		ref := feedbackActorRef{kind, u}
		if seen[ref] {
			return
		}
		seen[ref] = true
		refs = append(refs, ref)
	}
	statusKeys := map[string]bool{}
	for i := range entries {
		e := &entries[i]
		addRef(e.ActorType, e.ActorID)
		if len(e.Details) == 0 {
			continue
		}
		var v any
		if json.Unmarshal(e.Details, &v) != nil {
			continue
		}
		walkActivityRefs(v, addRef)
		collectActivityStatusKeys(v, statusKeys)
	}
	names := h.feedbackActorNames(r, refs)
	actorNames := map[string]string{}
	for _, ref := range refs {
		if name := names[ref]; name != "" {
			actorNames[ref.kind+":"+uuidToString(ref.id)] = name
		}
	}
	for i := range entries {
		e := &entries[i]
		if e.ActorName == "" && e.ActorID != "" {
			e.ActorName = actorNames[e.ActorType+":"+e.ActorID]
		}
	}
	statusNames := map[string]string{}
	for key := range statusKeys {
		if name := resolver.Name(ctx, h.Queries, key); name != "" {
			statusNames[key] = name
		}
	}
	return entries, actorNames, statusNames, true
}

// walkActivityRefs finds the member/agent/squad ids activity details name so
// the read-only timeline can resolve them to display names.
func walkActivityRefs(v any, add func(kind, id string)) {
	switch x := v.(type) {
	case map[string]any:
		for k, val := range x {
			if strings.HasSuffix(k, "_type") {
				base := strings.TrimSuffix(k, "_type")
				if kind, ok := val.(string); ok {
					if id, ok := x[base+"_id"].(string); ok {
						add(kind, id)
					}
				}
			}
			switch k {
			case "agent_id", "from_agent_id", "to_agent_id":
				if id, ok := val.(string); ok {
					add("agent", id)
				}
			case "actor_refs":
				if arr, ok := val.([]any); ok {
					for _, item := range arr {
						m, ok := item.(map[string]any)
						if !ok {
							continue
						}
						kind, _ := m["type"].(string)
						id, _ := m["id"].(string)
						add(kind, id)
					}
				}
			}
			walkActivityRefs(val, add)
		}
	case []any:
		for _, item := range x {
			walkActivityRefs(item, add)
		}
	}
}

// collectActivityStatusKeys collects the status keys status-like activity
// details carry so custom statuses can be named outside the hub.
func collectActivityStatusKeys(v any, keys map[string]bool) {
	switch x := v.(type) {
	case map[string]any:
		for _, k := range []string{"from", "to"} {
			if s, ok := x[k].(string); ok && s != "" {
				keys[s] = true
			}
		}
		for _, val := range x {
			collectActivityStatusKeys(val, keys)
		}
	case []any:
		for _, item := range x {
			collectActivityStatusKeys(item, keys)
		}
	}
}
