package handler

import (
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	squadGraphDefaultWindowHours = 24
	squadGraphMaxWindowHours     = 24 * 7
	// Caps keep one busy squad from turning the picture into a wall of edges
	// and the request into a scan. The response says when either was hit.
	squadGraphRunLimit           = 300
	squadGraphAssignedIssueLimit = 60
)

// SquadGraphResponse is the snapshot the squad's run graph is drawn from. It
// carries the moving parts only: the squad's roster and each agent's presence
// come from the members and members/status endpoints the page already reads.
type SquadGraphResponse struct {
	SquadID     string            `json:"squad_id"`
	WindowHours int               `json:"window_hours"`
	GeneratedAt string            `json:"generated_at"`
	Issues      []SquadGraphIssue `json:"issues"`
	Runs        []SquadGraphRun   `json:"runs"`
	// Truncated is set when a cap dropped runs or assigned issues.
	Truncated bool `json:"truncated"`
}

type SquadGraphIssue struct {
	ID             string  `json:"id"`
	Identifier     string  `json:"identifier"`
	Title          string  `json:"title"`
	Status         string  `json:"status"`
	StatusCategory string  `json:"status_category"`
	AssigneeType   *string `json:"assignee_type"`
	AssigneeID     *string `json:"assignee_id"`
	ParentIssueID  *string `json:"parent_issue_id"`
	// CreatorType is "member" or "agent"; the graph falls back to a member
	// creator when no run on the issue names who asked for it.
	CreatorType string  `json:"creator_type"`
	CreatorID   *string `json:"creator_id"`
	// AssignedToSquad separates the squad's own intake from issues its agents
	// were pulled into by a mention or a hand-off.
	AssignedToSquad bool `json:"assigned_to_squad"`
	// BlockedBy lists the blockers that are themselves on this graph, so every
	// id resolves to a node. BlockedCount counts every open blocker.
	BlockedBy    []string `json:"blocked_by"`
	BlockedCount int      `json:"blocked_count"`
	UpdatedAt    string   `json:"updated_at"`
}

type SquadGraphRun struct {
	ID      string `json:"id"`
	AgentID string `json:"agent_id"`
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
	Sources []SquadGraphRunSource `json:"sources"`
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
	// ToolCalls, LastTool and LastToolSeq are filled for runs in flight only;
	// a finished run's calls are in its transcript.
	ToolCalls int     `json:"tool_calls"`
	LastTool  *string `json:"last_tool"`
	// LastToolSeq is the task_message seq of LastTool, so a client applying
	// streamed task:message frames can skip the ones already counted here.
	LastToolSeq int `json:"last_tool_seq"`
}

// SquadGraphRunSource is one run that caused another. Via says how:
// "trigger" for the comment that started the run, "coalesced" for an earlier
// comment folded into it while it waited, "delegated" when no comment names
// an upstream and the run's own lineage column does.
type SquadGraphRunSource struct {
	TaskID    string  `json:"task_id"`
	AgentID   string  `json:"agent_id"`
	Via       string  `json:"via"`
	CommentID *string `json:"comment_id"`
}

// squadGraphRunInFlight reports whether a run can still be calling tools.
func squadGraphRunInFlight(status string) bool {
	switch status {
	case "dispatched", "running", "waiting_local_directory":
		return true
	}
	return false
}

// squadGraphRunSources groups the upstream runs of each task. Rows arrive per
// answered comment, oldest first; a run that reached the task through several
// comments is named once, as the trigger when any of them is.
func squadGraphRunSources(rows []db.ListSquadGraphRunSourcesRow) map[pgtype.UUID][]SquadGraphRunSource {
	out := map[pgtype.UUID][]SquadGraphRunSource{}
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
		out[row.TaskID] = append(out[row.TaskID], SquadGraphRunSource{
			TaskID:    uuidToString(row.SourceTaskID),
			AgentID:   uuidToString(row.SourceAgentID),
			Via:       via,
			CommentID: uuidToPtr(row.CommentID),
		})
	}
	return out
}

// GetSquadGraph returns the issues and runs a squad's graph draws: who picked
// up what, who handed work to whom, what waits on what, and how each run is
// going. Issues in projects the caller cannot see are left out; their runs
// stay as restricted entries so a chain through them is not cut.
func (h *Handler) GetSquadGraph(w http.ResponseWriter, r *http.Request) {
	squad, workspaceID, ok := h.loadSquadInWorkspace(w, r)
	if !ok {
		return
	}

	windowHours := squadGraphDefaultWindowHours
	if raw := r.URL.Query().Get("window_hours"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > squadGraphMaxWindowHours {
			writeError(w, http.StatusBadRequest, "window_hours must be between 1 and "+strconv.Itoa(squadGraphMaxWindowHours))
			return
		}
		windowHours = parsed
	}
	now := time.Now()
	since := now.Add(-time.Duration(windowHours) * time.Hour)

	members, err := h.Queries.ListSquadMembers(r.Context(), squad.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list squad members")
		return
	}
	agentIDs := []pgtype.UUID{squad.LeaderID}
	for _, member := range members {
		if member.MemberType == "agent" && member.MemberID != squad.LeaderID {
			agentIDs = append(agentIDs, member.MemberID)
		}
	}

	runs, err := h.Queries.ListSquadGraphRuns(r.Context(), db.ListSquadGraphRunsParams{
		AgentIds: agentIDs,
		SquadID:  squad.ID,
		Since:    pgtype.Timestamptz{Time: since, Valid: true},
		RowLimit: squadGraphRunLimit + 1,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list squad runs")
		return
	}
	truncated := len(runs) > squadGraphRunLimit
	if truncated {
		runs = runs[:squadGraphRunLimit]
	}

	seenIssue := map[pgtype.UUID]struct{}{}
	runIssueIDs := make([]pgtype.UUID, 0, len(runs))
	for _, run := range runs {
		if _, seen := seenIssue[run.IssueID]; !seen {
			seenIssue[run.IssueID] = struct{}{}
			runIssueIDs = append(runIssueIDs, run.IssueID)
		}
	}

	issues, err := h.Queries.ListSquadGraphIssues(r.Context(), db.ListSquadGraphIssuesParams{
		WorkspaceID:   squad.WorkspaceID,
		IssueIds:      runIssueIDs,
		SquadID:       squad.ID,
		AssignedLimit: squadGraphAssignedIssueLimit + 1,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list squad issues")
		return
	}

	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}

	prefix := h.getIssuePrefix(r.Context(), squad.WorkspaceID)
	statusResolver := issuestatus.NewResolver(squad.WorkspaceID)
	resp := SquadGraphResponse{
		SquadID:     uuidToString(squad.ID),
		WindowHours: windowHours,
		GeneratedAt: now.UTC().Format(time.RFC3339),
		Issues:      make([]SquadGraphIssue, 0, len(issues)),
		Runs:        make([]SquadGraphRun, 0, len(runs)),
	}

	visibleIssue := map[pgtype.UUID]int{}
	hiddenIssue := map[pgtype.UUID]struct{}{}
	visibleIDs := make([]pgtype.UUID, 0, len(issues))
	assignedWithoutRun := 0
	for _, issue := range issues {
		if !hidden.CanSeeProject(issue.ProjectID) {
			hiddenIssue[issue.ID] = struct{}{}
			continue
		}
		assigned := issue.AssigneeType.Valid && issue.AssigneeType.String == "squad" && issue.AssigneeID == squad.ID
		if _, hasRun := seenIssue[issue.ID]; !hasRun {
			// The query reads one row past the cap to learn whether the
			// backlog was cut; that extra row is not drawn.
			assignedWithoutRun++
			if assignedWithoutRun > squadGraphAssignedIssueLimit {
				truncated = true
				continue
			}
		}
		visibleIssue[issue.ID] = len(resp.Issues)
		visibleIDs = append(visibleIDs, issue.ID)
		resp.Issues = append(resp.Issues, SquadGraphIssue{
			ID:              uuidToString(issue.ID),
			Identifier:      prefix + "-" + strconv.Itoa(int(issue.Number)),
			Title:           issue.Title,
			Status:          issue.Status,
			StatusCategory:  issuestatus.WireCategory(issue.Status, statusResolver.Category(r.Context(), h.Queries, issue.Status)),
			AssigneeType:    textToPtr(issue.AssigneeType),
			AssigneeID:      uuidToPtr(issue.AssigneeID),
			ParentIssueID:   uuidToPtr(issue.ParentIssueID),
			CreatorType:     issue.CreatorType,
			CreatorID:       uuidToPtr(issue.CreatorID),
			AssignedToSquad: assigned,
			BlockedBy:       []string{},
			UpdatedAt:       timestampToString(issue.UpdatedAt),
		})
	}

	if len(visibleIDs) > 0 {
		blockers, err := h.Queries.ListIssueBlockers(r.Context(), db.ListIssueBlockersParams{WorkspaceID: squad.WorkspaceID, IssueIds: visibleIDs})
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
			if _, onGraph := visibleIssue[blocker.ID]; onGraph {
				resp.Issues[index].BlockedBy = append(resp.Issues[index].BlockedBy, uuidToString(blocker.ID))
			}
		}
	}

	// A run on a hidden issue is drawn without its issue; one whose issue is
	// gone is not drawn at all.
	drawn := make([]db.ListSquadGraphRunsRow, 0, len(runs))
	drawnIDs := make([]pgtype.UUID, 0, len(runs))
	inFlightIDs := make([]pgtype.UUID, 0, len(runs))
	for _, run := range runs {
		_, visible := visibleIssue[run.IssueID]
		_, restricted := hiddenIssue[run.IssueID]
		if !visible && !restricted {
			continue
		}
		drawn = append(drawn, run)
		drawnIDs = append(drawnIDs, run.ID)
		if visible && squadGraphRunInFlight(run.Status) {
			inFlightIDs = append(inFlightIDs, run.ID)
		}
	}

	sources := map[pgtype.UUID][]SquadGraphRunSource{}
	if len(drawnIDs) > 0 {
		rows, err := h.Queries.ListSquadGraphRunSources(r.Context(), drawnIDs)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list run sources")
			return
		}
		sources = squadGraphRunSources(rows)
	}

	type toolStats struct {
		calls   int
		lastSeq int
		last    string
	}
	tools := map[pgtype.UUID]toolStats{}
	if len(inFlightIDs) > 0 {
		rows, err := h.Queries.ListSquadGraphToolCalls(r.Context(), inFlightIDs)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list tool calls")
			return
		}
		for _, row := range rows {
			tools[row.TaskID] = toolStats{calls: int(row.ToolCalls), lastSeq: int(row.LastSeq), last: row.LastTool}
		}
	}

	for _, run := range drawn {
		runSources := sources[run.ID]
		if len(runSources) == 0 && run.DelegatedFromTaskID.Valid {
			runSources = []SquadGraphRunSource{{
				TaskID:  uuidToString(run.DelegatedFromTaskID),
				AgentID: uuidToString(run.DelegatedFromAgentID),
				Via:     "delegated",
			}}
		}
		if runSources == nil {
			runSources = []SquadGraphRunSource{}
		}
		if _, restricted := hiddenIssue[run.IssueID]; restricted {
			// An allowlist, as restrictedTaskResponse is: a field added to
			// the full entry below stays out of this one until it is put here.
			for i := range runSources {
				runSources[i].CommentID = nil
			}
			resp.Runs = append(resp.Runs, SquadGraphRun{
				ID:            uuidToString(run.ID),
				AgentID:       uuidToString(run.AgentID),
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
		resp.Runs = append(resp.Runs, SquadGraphRun{
			ID:                uuidToString(run.ID),
			AgentID:           uuidToString(run.AgentID),
			RuntimeID:         uuidToString(run.RuntimeID),
			IssueID:           uuidToString(run.IssueID),
			Status:            run.Status,
			IsLeaderTask:      run.IsLeaderTask,
			Sources:           runSources,
			TriggerAuthorType: textToPtr(run.TriggerAuthorType),
			TriggerAuthorID:   uuidToPtr(run.TriggerAuthorID),
			RetryOfTaskID:     uuidToPtr(run.RetryOfTaskID),
			RerunOfTaskID:     uuidToPtr(run.RerunOfTaskID),
			OriginatorUserID:  uuidToPtr(run.OriginatorUserID),
			AccountableUserID: uuidToPtr(run.AccountableUserID),
			CreatedAt:         timestampToString(run.CreatedAt),
			StartedAt:         timestampToPtr(run.StartedAt),
			CompletedAt:       timestampToPtr(run.CompletedAt),
			FailureReason:     textToPtr(run.FailureReason),
			ToolCalls:         stats.calls,
			LastTool:          lastTool,
			LastToolSeq:       stats.lastSeq,
		})
	}
	resp.Truncated = truncated

	writeJSON(w, http.StatusOK, resp)
}
