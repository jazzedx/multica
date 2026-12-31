package handler

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	collaborationDefaultWindowHours = 24
	// collaborationMaxWindowHours caps a bounded snapshot at 30 days. Zero asks
	// for the whole history: the task board's "all time" period.
	collaborationMaxWindowHours = 24 * 30
)

// Caps keep one busy workspace from turning a board into a wall of marks. The
// response says when any was hit. Variables so a test can lower them.
var (
	collaborationRunLimit     = 2000
	collaborationBacklogLimit = 100
	collaborationIssueLimit   = 1000
)

// CollaborationResponse is the snapshot the workspace boards are drawn from:
// the window's runs on issues, the issues they belong to as whole trees, and
// a count of the runs that belong to no issue. The three boards (by agent, by
// squad, by task) read this one answer, so they cannot disagree; a squad's
// own run graph reads the same answer narrowed to that squad.
type CollaborationResponse struct {
	WindowHours int                  `json:"window_hours"`
	GeneratedAt string               `json:"generated_at"`
	Issues      []CollaborationIssue `json:"issues"`
	Runs        []CollaborationRun   `json:"runs"`
	// Unattached counts the runs with no issue: chats, autopilots that filed
	// nothing, quick creates. It is the workspace's count: one squad's
	// snapshot leaves it empty.
	Unattached []CollaborationUnattachedRuns `json:"unattached"`
	// IssueDurations holds board stats time in four bands per visible issue.
	IssueDurations map[string]CollaborationIssueDuration `json:"issue_durations,omitempty"`
	// IssueStages holds the time each visible issue spent in each status it
	// visited, with the four reason bands split per status. A status the issue
	// is still in has no left_at and counts up to the snapshot.
	IssueStages map[string][]CollaborationIssueStage `json:"issue_stages,omitempty"`
	// Truncated is set when a cap dropped runs, backlog issues or tree rows.
	Truncated bool `json:"truncated"`
}

type CollaborationIssue struct {
	ID             string  `json:"id"`
	Identifier     string  `json:"identifier"`
	Title          string  `json:"title"`
	Description    string  `json:"description"`
	Status         string  `json:"status"`
	StatusCategory string  `json:"status_category"`
	AssigneeType   *string `json:"assignee_type"`
	AssigneeID     *string `json:"assignee_id"`
	ParentIssueID  *string `json:"parent_issue_id"`
	ProjectID      *string `json:"project_id"`
	// RootIssueID is the top of this issue's tree as the caller sees it: the
	// topmost ancestor they may see, or the issue itself. It is in Issues
	// unless the row cap cut it.
	RootIssueID string  `json:"root_issue_id"`
	CreatorType string  `json:"creator_type"`
	CreatorID   *string `json:"creator_id"`
	// RequesterID is who asked for the issue: the requester recorded on it,
	// else the person behind its first run ever. Null when neither names
	// anyone. It does not depend on the window.
	RequesterID *string `json:"requester_id"`
	// BlockedBy lists the blockers that are themselves in the snapshot.
	// BlockedCount counts every open blocker.
	BlockedBy    []string `json:"blocked_by"`
	BlockedCount int      `json:"blocked_count"`
	CreatedAt    string   `json:"created_at"`
	UpdatedAt    string   `json:"updated_at"`
	// CompletedAt is the last time the issue entered a done-category status;
	// null when its recorded history never did (cancelled is not done).
	CompletedAt *string `json:"completed_at"`
}

type CollaborationRun struct {
	ID      string `json:"id"`
	AgentID string `json:"agent_id"`
	// SquadID is the squad the run is attributed to; null for work an agent
	// did outside any squad.
	SquadID *string `json:"squad_id"`
	// Restricted marks a run on an issue in a project the caller cannot see.
	// It keeps its place in the chain and says how it is going, and nothing
	// about what it is working on: IssueID is empty and the fields below
	// that describe the issue, the people or the work are left out.
	Restricted bool `json:"restricted"`
	// RuntimeID lets a client open the run's transcript without another read.
	RuntimeID    string `json:"runtime_id"`
	IssueID      string `json:"issue_id"`
	Status       string `json:"status"`
	IsLeaderTask bool   `json:"is_leader_task"`
	// Sources names the runs that caused this one. It is empty when a person,
	// an automation or the assignment itself started it.
	Sources []CollaborationRunSource `json:"sources"`
	// TriggerAuthorType is "member" or "agent" when a comment started the run.
	TriggerAuthorType *string `json:"trigger_author_type"`
	TriggerAuthorID   *string `json:"trigger_author_id"`
	RetryOfTaskID     *string `json:"retry_of_task_id"`
	RerunOfTaskID     *string `json:"rerun_of_task_id"`
	// OriginatorUserID and AccountableUserID are the person at the top of the
	// chain that led to this run; null when nobody is, as with an autopilot.
	// A queued run that absorbs a later comment takes that comment's people,
	// so read them from the run a chain starts at.
	OriginatorUserID  *string `json:"originator_user_id"`
	AccountableUserID *string `json:"accountable_user_id"`
	CreatedAt         string  `json:"created_at"`
	StartedAt         *string `json:"started_at"`
	CompletedAt       *string `json:"completed_at"`
	FailureReason     *string `json:"failure_reason"`
	// TranscriptPurgedAt and TranscriptPurgedBy say an admin cleared the
	// run's log, so a client opening the transcript can say so instead of
	// showing a run that recorded nothing.
	TranscriptPurgedAt *string `json:"transcript_purged_at,omitempty"`
	TranscriptPurgedBy string  `json:"transcript_purged_by,omitempty"`
	// ToolCalls, LastTool and LastToolSeq are filled for runs in flight only;
	// a finished run's calls are in its transcript.
	ToolCalls int     `json:"tool_calls"`
	LastTool  *string `json:"last_tool"`
	// LastToolSeq is the task_message seq of LastTool.
	LastToolSeq int `json:"last_tool_seq"`
}

// CollaborationRunSource is one run that caused another. Via says how:
// "trigger" for the comment that started the run, "coalesced" for an earlier
// comment folded into it while it waited, "delegated" when no comment names
// an upstream and the run's own lineage column does.
type CollaborationRunSource struct {
	TaskID  string `json:"task_id"`
	AgentID string `json:"agent_id"`
	// SquadID is the squad the upstream run was for; null for a run outside
	// any squad. It is here because the upstream may be older than the
	// snapshot, and then nothing else says where the work came from.
	SquadID   *string `json:"squad_id"`
	Via       string  `json:"via"`
	CommentID *string `json:"comment_id"`
}

type CollaborationUnattachedRuns struct {
	AgentID string `json:"agent_id"`
	// Kind is "chat", "autopilot" or "other".
	Kind     string `json:"kind"`
	Runs     int    `json:"runs"`
	InFlight int    `json:"in_flight"`
	Failed   int    `json:"failed"`
}

// collaborationRunInFlight reports whether a run can still be calling tools.
func collaborationRunInFlight(status string) bool {
	switch status {
	case "dispatched", "running", "waiting_local_directory":
		return true
	}
	return false
}

// collaborationRunSources groups the upstream runs of each task. Rows arrive
// per answered comment, oldest first; a run that reached the task through
// several comments is named once, as the trigger when any of them is.
func collaborationRunSources(rows []db.ListCollaborationRunSourcesRow) map[pgtype.UUID][]CollaborationRunSource {
	out := map[pgtype.UUID][]CollaborationRunSource{}
	at := map[[2]pgtype.UUID]int{}
	for _, row := range rows {
		via := "coalesced"
		if row.IsTrigger {
			via = "trigger"
		}
		key := [2]pgtype.UUID{row.TaskID, row.SourceTaskID}
		if index, seen := at[key]; seen {
			if row.IsTrigger {
				out[row.TaskID][index].Via = via
				out[row.TaskID][index].CommentID = uuidToPtr(row.CommentID)
			}
			continue
		}
		at[key] = len(out[row.TaskID])
		out[row.TaskID] = append(out[row.TaskID], CollaborationRunSource{
			TaskID:    uuidToString(row.SourceTaskID),
			AgentID:   uuidToString(row.SourceAgentID),
			SquadID:   uuidToPtr(row.SourceSquadID),
			Via:       via,
			CommentID: uuidToPtr(row.CommentID),
		})
	}
	return out
}

// GetCollaboration returns the workspace's collaboration snapshot, or one
// squad's part of it when squad_id is given: the runs attributed to that
// squad and its own assigned backlog. Runs of agents the caller may not see
// are left out, as are issues in projects the caller cannot see; the runs on
// those issues stay as restricted entries so a chain through them is not cut.
// Guests are kept from this route by the guest allowlist.
func (h *Handler) GetCollaboration(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	member, ok := h.workspaceMember(w, r, workspaceID)
	if !ok {
		return
	}

	windowHours := collaborationDefaultWindowHours
	if raw := r.URL.Query().Get("window_hours"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 || parsed > collaborationMaxWindowHours {
			writeError(w, http.StatusBadRequest, "window_hours must be between 0 and "+strconv.Itoa(collaborationMaxWindowHours))
			return
		}
		windowHours = parsed
	}
	now := time.Now()
	sinceTime := now.Add(-time.Duration(windowHours) * time.Hour)
	if windowHours == 0 {
		// The whole history. The queries compare against this timestamp, so it
		// must be a real instant rather than a null one.
		sinceTime = time.Date(1970, 1, 1, 0, 0, 0, 0, time.UTC)
	}
	since := pgtype.Timestamptz{Time: sinceTime, Valid: true}
	wsUUID := parseUUID(workspaceID)

	// Left invalid, the queries read the whole workspace. That is for a request
	// that does not name a squad at all: an empty squad_id is a malformed one,
	// so a caller that lost its squad's id is not handed everyone's runs.
	var squadID pgtype.UUID
	if query := r.URL.Query(); query.Has("squad_id") {
		parsed, ok := parseUUIDOrBadRequest(w, query.Get("squad_id"), "squad_id")
		if !ok {
			return
		}
		squad, err := h.Queries.GetSquadInWorkspace(r.Context(), db.GetSquadInWorkspaceParams{ID: parsed, WorkspaceID: wsUUID})
		if err != nil {
			writeError(w, http.StatusNotFound, "squad not found")
			return
		}
		squadID = squad.ID
	}

	hiddenAgents, ok := h.dashboardRestrictedAgents(w, r, workspaceID, member.Role)
	if !ok {
		return
	}
	issueHiddenAgents, ok := h.withoutPersonalCopies(w, r, workspaceID, member.Role, hiddenAgents)
	if !ok {
		return
	}
	hiddenAgentIDs := make([]pgtype.UUID, 0, len(issueHiddenAgents))
	for id := range issueHiddenAgents {
		hiddenAgentIDs = append(hiddenAgentIDs, parseUUID(id))
	}
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}

	runs, err := h.Queries.ListCollaborationRuns(r.Context(), db.ListCollaborationRunsParams{
		WorkspaceID:    wsUUID,
		Since:          since,
		HiddenAgentIds: hiddenAgentIDs,
		SquadID:        squadID,
		RowLimit:       int32(collaborationRunLimit + 1),

		IssueOnlyAgentIds: issueOnlyAgents(hiddenAgents, issueHiddenAgents),
		HiddenProjectIds:  hidden.Param(),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list runs")
		return
	}
	truncated := len(runs) > collaborationRunLimit
	if truncated {
		runs = runs[:collaborationRunLimit]
	}
	seenIssue := map[pgtype.UUID]struct{}{}
	runIssueIDs := make([]pgtype.UUID, 0, len(runs))
	for _, run := range runs {
		if _, seen := seenIssue[run.IssueID]; !seen {
			seenIssue[run.IssueID] = struct{}{}
			runIssueIDs = append(runIssueIDs, run.IssueID)
		}
	}

	issues, err := h.Queries.ListCollaborationIssues(r.Context(), db.ListCollaborationIssuesParams{
		WorkspaceID:      wsUUID,
		IssueIds:         runIssueIDs,
		SquadID:          squadID,
		HiddenProjectIds: hidden.Param(),
		BacklogLimit:     int32(collaborationBacklogLimit),
		RowLimit:         int32(collaborationIssueLimit + 1),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list issues")
		return
	}
	if len(issues) > collaborationIssueLimit {
		truncated = true
		issues = issues[:collaborationIssueLimit]
	}
	if len(issues) > 0 && issues[0].BacklogTruncated {
		truncated = true
	}

	// The issues query returns only what the caller may see, so a run's
	// hidden issue has to be asked for by name.
	hiddenIssue := map[pgtype.UUID]struct{}{}
	if !hidden.Empty() && len(runIssueIDs) > 0 {
		ids, err := h.Queries.ListCollaborationHiddenIssueIDs(r.Context(), db.ListCollaborationHiddenIssueIDsParams{
			WorkspaceID:      wsUUID,
			IssueIds:         runIssueIDs,
			HiddenProjectIds: hidden.IDs(),
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to resolve issue access")
			return
		}
		for _, id := range ids {
			hiddenIssue[id] = struct{}{}
		}
	}

	prefix := h.getIssuePrefix(r.Context(), wsUUID)
	statusResolver := issuestatus.NewResolver(wsUUID)
	resp := CollaborationResponse{
		WindowHours: windowHours,
		GeneratedAt: now.UTC().Format(time.RFC3339),
		Issues:      make([]CollaborationIssue, 0, len(issues)),
		Unattached:  []CollaborationUnattachedRuns{},
	}

	visibleIssue := map[pgtype.UUID]int{}
	visibleIDs := make([]pgtype.UUID, 0, len(issues))
	for _, issue := range issues {
		// The query already left hidden issues out; this is the same rule
		// asked again, so a change to one cannot leak through the other.
		if !hidden.CanSeeProject(issue.ProjectID) {
			continue
		}
		visibleIssue[issue.ID] = len(resp.Issues)
		visibleIDs = append(visibleIDs, issue.ID)
		resp.Issues = append(resp.Issues, CollaborationIssue{
			ID:             uuidToString(issue.ID),
			Identifier:     prefix + "-" + strconv.Itoa(int(issue.Number)),
			Title:          issue.Title,
			Description:    issue.Description,
			Status:         issue.Status,
			StatusCategory: issuestatus.WireCategory(issue.Status, statusResolver.Category(r.Context(), h.Queries, issue.Status)),
			AssigneeType:   textToPtr(issue.AssigneeType),
			AssigneeID:     uuidToPtr(issue.AssigneeID),
			ParentIssueID:  uuidToPtr(issue.ParentIssueID),
			ProjectID:      uuidToPtr(issue.ProjectID),
			RootIssueID:    uuidToString(issue.RootID),
			CreatorType:    issue.CreatorType,
			CreatorID:      uuidToPtr(issue.CreatorID),
			RequesterID:    uuidToPtr(issue.RequesterUserID),
			BlockedBy:      []string{},
			CreatedAt:      timestampToString(issue.CreatedAt),
			UpdatedAt:      timestampToString(issue.UpdatedAt),
		})
	}

	// A parent the caller cannot see, or that fell to the row cap, is not
	// named: root_issue_id already says which tree the issue is drawn in.
	for i := range resp.Issues {
		if parent := resp.Issues[i].ParentIssueID; parent != nil {
			if _, listed := visibleIssue[parseUUID(*parent)]; !listed {
				resp.Issues[i].ParentIssueID = nil
			}
		}
	}

	if len(visibleIDs) > 0 {
		blockers, err := h.Queries.ListIssueBlockers(r.Context(), db.ListIssueBlockersParams{WorkspaceID: wsUUID, IssueIds: visibleIDs})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list issue blockers")
			return
		}
		for _, blocker := range blockers {
			index, ok := visibleIssue[blocker.IssueID]
			if !ok {
				continue
			}
			if !blocker.Closed.Bool {
				resp.Issues[index].BlockedCount++
			}
			if _, listed := visibleIssue[blocker.ID]; listed {
				resp.Issues[index].BlockedBy = append(resp.Issues[index].BlockedBy, uuidToString(blocker.ID))
			}
		}

	}

	// Only the issues that name no requester of their own are asked about.
	unnamed := make([]pgtype.UUID, 0, len(visibleIDs))
	for _, id := range visibleIDs {
		if resp.Issues[visibleIssue[id]].RequesterID == nil {
			unnamed = append(unnamed, id)
		}
	}
	if len(unnamed) > 0 {
		requesters, err := h.Queries.ListCollaborationIssueRequesters(r.Context(), unnamed)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list issue requesters")
			return
		}
		for _, requester := range requesters {
			if index, ok := visibleIssue[requester.IssueID]; ok {
				resp.Issues[index].RequesterID = uuidToPtr(requester.UserID)
			}
		}
	}

	// A run on a hidden issue is drawn without its issue; one whose issue is
	// gone, or fell to the issue cap, is not drawn at all.
	drawn := make([]db.ListCollaborationRunsRow, 0, len(runs))
	for _, run := range runs {
		_, visible := visibleIssue[run.IssueID]
		_, restricted := hiddenIssue[run.IssueID]
		if restricted {
			// A colleague's copy is shown only on issues the caller can read.
			// The query leaves these out ahead of the limit; this is the same
			// rule asked again.
			if _, hidden := hiddenAgents[uuidToString(run.AgentID)]; hidden {
				continue
			}
		}
		if visible || restricted {
			drawn = append(drawn, run)
		}
	}
	entries, failure, err := h.collaborationRunEntries(r.Context(), drawn, hiddenIssue)
	if err != nil {
		writeError(w, http.StatusInternalServerError, failure)
		return
	}
	resp.Runs = entries
	for i := range resp.Runs {
		// An agent the caller may not see is not named as an upstream, nor as
		// the author of the comment that started the run.
		run := &resp.Runs[i]
		notNamed := issueHiddenAgents
		if run.Restricted {
			notNamed = hiddenAgents
		}
		sources := make([]CollaborationRunSource, 0, len(run.Sources))
		for _, source := range run.Sources {
			if _, restricted := notNamed[source.AgentID]; !restricted {
				sources = append(sources, source)
			}
		}
		run.Sources = sources
		if run.TriggerAuthorType != nil && *run.TriggerAuthorType == "agent" && run.TriggerAuthorID != nil {
			if _, restricted := notNamed[*run.TriggerAuthorID]; restricted {
				run.TriggerAuthorType, run.TriggerAuthorID = nil, nil
			}
		}
	}
	if len(visibleIDs) > 0 {
		durations, stages, completed, err := h.collaborationIssueDurations(r.Context(), wsUUID, issues, drawn, visibleIssue, now)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to build issue durations")
			return
		}
		resp.IssueDurations = durations
		resp.IssueStages = stages
		for id, at := range completed {
			if index, ok := visibleIssue[parseUUID(id)]; ok {
				resp.Issues[index].CompletedAt = at
			}
		}
	}

	resp.Truncated = truncated

	// Runs with no issue are counted for the workspace, not for one squad.
	if squadID.Valid {
		writeJSON(w, http.StatusOK, resp)
		return
	}

	unattached, err := h.Queries.ListCollaborationUnattachedRuns(r.Context(), db.ListCollaborationUnattachedRunsParams{
		WorkspaceID: wsUUID,
		Since:       since,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to count unattached runs")
		return
	}
	for _, row := range unattached {
		agentID := uuidToString(row.AgentID)
		if _, restricted := hiddenAgents[agentID]; restricted {
			continue
		}
		resp.Unattached = append(resp.Unattached, CollaborationUnattachedRuns{
			AgentID:  agentID,
			Kind:     row.Kind,
			Runs:     int(row.Runs),
			InFlight: int(row.InFlight),
			Failed:   int(row.Failed),
		})
	}

	writeJSON(w, http.StatusOK, resp)
}

// collaborationRunEntries turns run rows into the entries the snapshot
// carries, reading each run's upstreams and, for the visible ones in flight,
// its tool calls. A run whose issue is in hiddenIssue comes out restricted.
// On an error the string is the message to answer with.
func (h *Handler) collaborationRunEntries(ctx context.Context, drawn []db.ListCollaborationRunsRow, hiddenIssue map[pgtype.UUID]struct{}) ([]CollaborationRun, string, error) {
	out := make([]CollaborationRun, 0, len(drawn))
	drawnIDs := make([]pgtype.UUID, 0, len(drawn))
	inFlightIDs := make([]pgtype.UUID, 0, len(drawn))
	for _, run := range drawn {
		drawnIDs = append(drawnIDs, run.ID)
		if _, restricted := hiddenIssue[run.IssueID]; !restricted && collaborationRunInFlight(run.Status) {
			inFlightIDs = append(inFlightIDs, run.ID)
		}
	}

	sources := map[pgtype.UUID][]CollaborationRunSource{}
	if len(drawnIDs) > 0 {
		rows, err := h.Queries.ListCollaborationRunSources(ctx, drawnIDs)
		if err != nil {
			return nil, "failed to list run sources", err
		}
		sources = collaborationRunSources(rows)
	}

	type toolStats struct {
		calls   int
		lastSeq int
		last    string
	}
	tools := map[pgtype.UUID]toolStats{}
	if len(inFlightIDs) > 0 {
		rows, err := h.Queries.ListCollaborationToolCalls(ctx, inFlightIDs)
		if err != nil {
			return nil, "failed to list tool calls", err
		}
		for _, row := range rows {
			tools[row.TaskID] = toolStats{calls: int(row.ToolCalls), lastSeq: int(row.LastSeq), last: row.LastTool}
		}
	}

	for _, run := range drawn {
		runSources := sources[run.ID]
		if len(runSources) == 0 && run.DelegatedFromTaskID.Valid {
			runSources = []CollaborationRunSource{{
				TaskID:  uuidToString(run.DelegatedFromTaskID),
				AgentID: uuidToString(run.DelegatedFromAgentID),
				SquadID: uuidToPtr(run.DelegatedFromSquadID),
				Via:     "delegated",
			}}
		}
		if runSources == nil {
			runSources = []CollaborationRunSource{}
		}
		if _, restricted := hiddenIssue[run.IssueID]; restricted {
			// An allowlist, as restrictedTaskResponse is: a field added to
			// the full entry below stays out of this one until it is put here.
			for i := range runSources {
				runSources[i].CommentID = nil
			}
			out = append(out, CollaborationRun{
				ID:            uuidToString(run.ID),
				AgentID:       uuidToString(run.AgentID),
				SquadID:       uuidToPtr(run.SquadID),
				Restricted:    true,
				Status:        run.Status,
				IsLeaderTask:  run.IsLeaderTask,
				Sources:       runSources,
				RetryOfTaskID: uuidToPtr(run.RetryOfTaskID),
				RerunOfTaskID: uuidToPtr(run.RerunOfTaskID),
				CreatedAt:     timestampToString(run.CreatedAt),
				StartedAt:     timestampToPtr(run.StartedAt),
				CompletedAt:   timestampToPtr(run.CompletedAt),
				FailureReason: textToPtr(run.FailureReason),
			})
			continue
		}
		stats := tools[run.ID]
		var lastTool *string
		if stats.last != "" {
			lastTool = &stats.last
		}
		out = append(out, CollaborationRun{
			ID:                 uuidToString(run.ID),
			AgentID:            uuidToString(run.AgentID),
			SquadID:            uuidToPtr(run.SquadID),
			RuntimeID:          uuidToString(run.RuntimeID),
			IssueID:            uuidToString(run.IssueID),
			Status:             run.Status,
			IsLeaderTask:       run.IsLeaderTask,
			Sources:            runSources,
			TriggerAuthorType:  textToPtr(run.TriggerAuthorType),
			TriggerAuthorID:    uuidToPtr(run.TriggerAuthorID),
			RetryOfTaskID:      uuidToPtr(run.RetryOfTaskID),
			RerunOfTaskID:      uuidToPtr(run.RerunOfTaskID),
			OriginatorUserID:   uuidToPtr(run.OriginatorUserID),
			AccountableUserID:  uuidToPtr(run.AccountableUserID),
			CreatedAt:          timestampToString(run.CreatedAt),
			StartedAt:          timestampToPtr(run.StartedAt),
			CompletedAt:        timestampToPtr(run.CompletedAt),
			FailureReason:      textToPtr(run.FailureReason),
			TranscriptPurgedAt: timestampToPtr(run.TranscriptPurgedAt),
			TranscriptPurgedBy: uuidToString(run.TranscriptPurgedBy),
			ToolCalls:          stats.calls,
			LastTool:           lastTool,
			LastToolSeq:        stats.lastSeq,
		})
	}
	return out, "", nil
}
