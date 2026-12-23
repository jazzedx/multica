package handler

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Company usage (VTX-310): the member activity of every workspace in the
// instance, folded into one company view for the company admins (the owners
// and admins of the admin workspace). Same measures and the same definitions
// as dashboard_member_activity_fork.go; counts only, never content.

// CompanyAccessResponse is GET /api/company/access: whether the current
// workspace shows the company usage entry to this viewer.
type CompanyAccessResponse struct {
	Available bool `json:"available"`
}

// CompanyAdminWorkspaceRef names the workspace whose owners and admins are
// the company admins.
type CompanyAdminWorkspaceRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Slug string `json:"slug"`
}

// CompanyMemberActivityTotals is the company-wide sum. Nil on a measure
// means it could not be read and must show as unavailable, never as zero.
type CompanyMemberActivityTotals struct {
	// Workspaces is how many workspaces the figures cover.
	Workspaces int64 `json:"workspaces"`
	// Members is the roster across workspaces, each person once.
	Members int64 `json:"members"`
	// ActiveMembers needs every measure: with one missing it would be too low.
	ActiveMembers *int64 `json:"active_members"`
	MemberActivityCounts
	GroupChannelMessages *int64 `json:"group_channel_messages"`
}

// CompanyMemberActivityDay is one day of the company trend.
type CompanyMemberActivityDay struct {
	Date          string `json:"date"`
	ActiveMembers *int64 `json:"active_members"`
	MemberActivityCounts
}

// CompanyMemberActivityWorkspace is one workspace's line in the detail table.
type CompanyMemberActivityWorkspace struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Slug          string `json:"slug"`
	Members       int64  `json:"members"`
	ActiveMembers *int64 `json:"active_members"`
	MemberActivityCounts
	LastActiveOn *string `json:"last_active_on"`
	// ViewerRole is the viewer's role in this workspace, nil when the viewer
	// is not a member; the page only links into workspaces the viewer can open.
	ViewerRole *string `json:"viewer_role"`
}

// CompanyMemberActivityResponse is GET /api/company/member-activity.
type CompanyMemberActivityResponse struct {
	Days           int                              `json:"days"`
	Timezone       string                           `json:"timezone"`
	From           string                           `json:"from"`
	To             string                           `json:"to"`
	GeneratedAt    string                           `json:"generated_at"`
	AdminWorkspace CompanyAdminWorkspaceRef         `json:"admin_workspace"`
	Totals         CompanyMemberActivityTotals      `json:"totals"`
	Daily          []CompanyMemberActivityDay       `json:"daily"`
	Workspaces     []CompanyMemberActivityWorkspace `json:"workspaces"`
}

// companyActivityCount is one person's count of one measure on one day in one
// workspace.
type companyActivityCount struct {
	workspaceID string
	userID      string
	day         string
	fromGroup   bool
	total       int64
}

type companyActivityMeasure struct {
	rows []companyActivityCount
	err  error
}

type companyActivityMeasures struct {
	chats, messages, issues, comments companyActivityMeasure
}

// GetCompanyAccess serves GET /api/company/access. It answers available=false
// (not an error) in every workspace except the admin workspace and for
// everyone there except its owners and admins, so the rail can simply hide the
// entry. The route also refuses machine credentials.
func (h *Handler) GetCompanyAccess(w http.ResponseWriter, r *http.Request) {
	_, _, available, err := h.companyAdminViewer(r)
	if err != nil {
		slog.Warn("company access unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check company access")
		return
	}
	writeJSON(w, http.StatusOK, CompanyAccessResponse{Available: available})
}

// GetCompanyMemberActivity serves GET /api/company/member-activity: the
// company-wide totals, daily trend and per-workspace detail. Company admins
// only; everyone else gets 403. The route also refuses machine credentials.
func (h *Handler) GetCompanyMemberActivity(w http.ResponseWriter, r *http.Request) {
	admin, member, available, err := h.companyAdminViewer(r)
	if err != nil {
		slog.Warn("company member activity denied", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load company member activity")
		return
	}
	if !available {
		writeError(w, http.StatusForbidden, "company admins only")
		return
	}
	days := memberActivityDefaultDays
	if raw := r.URL.Query().Get("days"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > memberActivityMaxDays {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("days must be between 1 and %d", memberActivityMaxDays))
			return
		}
		days = parsed
	}
	ctx := r.Context()
	workspaces, err := h.Queries.ListCompanyWorkspaces(ctx)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("company workspaces unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load company member activity")
		return
	}
	people, err := h.Queries.ListCompanyMemberUserIDs(ctx)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("company roster unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load company member activity")
		return
	}
	roles, err := h.Queries.ListUserWorkspaceRoles(ctx, member.UserID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("company viewer roles unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load company member activity")
		return
	}
	viewerRoles := make(map[string]string, len(roles))
	for _, row := range roles {
		viewerRoles[uuidToString(row.WorkspaceID)] = row.Role
	}

	tz := h.resolveViewingTZ(r)
	loc := loadViewingLocation(tz)
	now := dayWindowNow()
	since := sinceFromDays(now, days-1, loc)
	workspaceIDs := make([]pgtype.UUID, len(workspaces))
	for i, ws := range workspaces {
		workspaceIDs[i] = ws.ID
	}
	measures := h.loadCompanyActivityMeasures(ctx, workspaceIDs, tz, pgtype.Timestamptz{Time: since, Valid: true}, pgtype.Timestamptz{Time: now, Valid: true})
	if err := ctx.Err(); err != nil && writeQueryCancellation(w, r, err) {
		return
	}
	for name, err := range map[string]error{
		"chats_started": measures.chats.err, "messages_sent": measures.messages.err,
		"issues_created": measures.issues.err, "comments": measures.comments.err,
	} {
		if err != nil {
			slog.Warn("company member activity measure unavailable", append(logger.RequestAttrs(r), "measure", name, "error", err)...)
		}
	}

	dates := make([]string, days)
	for i := range dates {
		dates[i] = since.AddDate(0, 0, i).Format(time.DateOnly)
	}
	resp := buildCompanyMemberActivity(workspaces, int64(len(people)), viewerRoles, dates, measures)
	resp.Timezone = tz
	resp.GeneratedAt = now.UTC().Format(time.RFC3339)
	resp.AdminWorkspace = CompanyAdminWorkspaceRef{ID: uuidToString(admin.ID), Name: admin.Name, Slug: admin.Slug}
	writeJSON(w, http.StatusOK, resp)
}

// loadCompanyActivityMeasures reads the four measures side by side, each in
// its own read-only transaction with its own statement timeout, so one that
// fails or times out leaves the others standing.
func (h *Handler) loadCompanyActivityMeasures(
	ctx context.Context,
	workspaceIDs []pgtype.UUID,
	tz string,
	since, until pgtype.Timestamptz,
) companyActivityMeasures {
	var out companyActivityMeasures
	var wg sync.WaitGroup
	read := func(dst *companyActivityMeasure, query func(context.Context, pgx.Tx) ([]companyActivityCount, error)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			dst.rows, dst.err = h.readCompanyActivity(ctx, memberActivityStatementTimeout, query)
		}()
	}
	read(&out.chats, func(ctx context.Context, tx pgx.Tx) ([]companyActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyMemberActivityChats(ctx, db.ListCompanyMemberActivityChatsParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		return mapCompanyActivity(rows, func(r db.ListCompanyMemberActivityChatsRow) companyActivityCount {
			return companyActivityCount{workspaceID: uuidToString(r.WorkspaceID), userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	read(&out.messages, func(ctx context.Context, tx pgx.Tx) ([]companyActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyMemberActivityMessages(ctx, db.ListCompanyMemberActivityMessagesParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		return mapCompanyActivity(rows, func(r db.ListCompanyMemberActivityMessagesRow) companyActivityCount {
			return companyActivityCount{workspaceID: uuidToString(r.WorkspaceID), userID: uuidToString(r.UserID), day: r.Day, fromGroup: r.FromGroup, total: r.Total}
		}), err
	})
	read(&out.issues, func(ctx context.Context, tx pgx.Tx) ([]companyActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyMemberActivityIssues(ctx, db.ListCompanyMemberActivityIssuesParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		return mapCompanyActivity(rows, func(r db.ListCompanyMemberActivityIssuesRow) companyActivityCount {
			return companyActivityCount{workspaceID: uuidToString(r.WorkspaceID), userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	read(&out.comments, func(ctx context.Context, tx pgx.Tx) ([]companyActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyMemberActivityComments(ctx, db.ListCompanyMemberActivityCommentsParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		return mapCompanyActivity(rows, func(r db.ListCompanyMemberActivityCommentsRow) companyActivityCount {
			return companyActivityCount{workspaceID: uuidToString(r.WorkspaceID), userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	wg.Wait()
	return out
}

func mapCompanyActivity[T any](rows []T, convert func(T) companyActivityCount) []companyActivityCount {
	out := make([]companyActivityCount, len(rows))
	for i, row := range rows {
		out[i] = convert(row)
	}
	return out
}

// readCompanyActivity runs one measure in a read-only transaction with its own
// statement timeout. SET LOCAL ends with the transaction, so neither setting
// follows the connection back to the pool.
func (h *Handler) readCompanyActivity(
	ctx context.Context,
	timeout time.Duration,
	query func(context.Context, pgx.Tx) ([]companyActivityCount, error),
) ([]companyActivityCount, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin company activity tx: %w", err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := tx.Exec(ctx, fmt.Sprintf("SET LOCAL statement_timeout = %d", timeout.Milliseconds())); err != nil {
		return nil, fmt.Errorf("set company activity statement_timeout: %w", err)
	}
	if _, err := tx.Exec(ctx, "SET LOCAL transaction_read_only = on"); err != nil {
		return nil, fmt.Errorf("set company activity transaction_read_only: %w", err)
	}
	return query(ctx, tx)
}

// buildCompanyMemberActivity folds the measures into the response: per
// workspace, per day and in total. Counts add up across workspaces; active
// members are distinct people, so someone active in two workspaces counts
// once in the total and once per day, and once in each workspace they used.
// A measure that could not be read is nil everywhere, and so are the active
// member figures that need it.
func buildCompanyMemberActivity(
	workspaces []db.ListCompanyWorkspacesRow,
	people int64,
	viewerRoles map[string]string,
	dates []string,
	m companyActivityMeasures,
) CompanyMemberActivityResponse {
	resp := CompanyMemberActivityResponse{
		Days: len(dates), From: dates[0], To: dates[len(dates)-1],
		Totals:     CompanyMemberActivityTotals{Workspaces: int64(len(workspaces)), Members: people},
		Daily:      make([]CompanyMemberActivityDay, len(dates)),
		Workspaces: make([]CompanyMemberActivityWorkspace, len(workspaces)),
	}
	index := make(map[string]int, len(workspaces))
	for i, ws := range workspaces {
		id := uuidToString(ws.ID)
		index[id] = i
		row := CompanyMemberActivityWorkspace{ID: id, Name: ws.Name, Slug: ws.Slug, Members: ws.Members}
		if role, ok := viewerRoles[id]; ok {
			row.ViewerRole = &role
		}
		resp.Workspaces[i] = row
	}
	dayIndex := make(map[string]int, len(dates))
	for i, date := range dates {
		dayIndex[date] = i
		resp.Daily[i].Date = date
	}

	complete := true
	// activePeople is everyone with a counted action in the period;
	// activeByDay and activeInWorkspace are the same set cut by day and by
	// workspace. A person appears once in each set, whatever they did.
	activePeople := map[string]struct{}{}
	activeByDay := make([]map[string]struct{}, len(dates))
	activeInWorkspace := make([]map[string]struct{}, len(workspaces))
	lastDay := make([]string, len(workspaces))

	tally := func(measure companyActivityMeasure, field func(*MemberActivityCounts) **int64) {
		if measure.err != nil {
			complete = false
			return
		}
		total := new(int64)
		*field(&resp.Totals.MemberActivityCounts) = total
		for i := range resp.Daily {
			*field(&resp.Daily[i].MemberActivityCounts) = new(int64)
		}
		for i := range resp.Workspaces {
			*field(&resp.Workspaces[i].MemberActivityCounts) = new(int64)
		}
		for _, row := range measure.rows {
			if row.fromGroup {
				continue
			}
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			*total += row.total
			**field(&resp.Daily[di].MemberActivityCounts) += row.total
			**field(&resp.Workspaces[wi].MemberActivityCounts) += row.total
			activePeople[row.userID] = struct{}{}
			if activeByDay[di] == nil {
				activeByDay[di] = map[string]struct{}{}
			}
			activeByDay[di][row.userID] = struct{}{}
			if activeInWorkspace[wi] == nil {
				activeInWorkspace[wi] = map[string]struct{}{}
			}
			activeInWorkspace[wi][row.userID] = struct{}{}
			lastDay[wi] = max(lastDay[wi], row.day)
		}
	}
	tally(m.chats, func(c *MemberActivityCounts) **int64 { return &c.ChatsStarted })
	tally(m.messages, func(c *MemberActivityCounts) **int64 { return &c.MessagesSent })
	tally(m.issues, func(c *MemberActivityCounts) **int64 { return &c.IssuesCreated })
	tally(m.comments, func(c *MemberActivityCounts) **int64 { return &c.Comments })

	if m.messages.err == nil {
		var group int64
		for _, row := range m.messages.rows {
			if row.fromGroup {
				group += row.total
			}
		}
		resp.Totals.GroupChannelMessages = &group
	}
	if complete {
		active := int64(len(activePeople))
		resp.Totals.ActiveMembers = &active
		for i := range resp.Daily {
			count := int64(len(activeByDay[i]))
			resp.Daily[i].ActiveMembers = &count
		}
		for i := range resp.Workspaces {
			count := int64(len(activeInWorkspace[i]))
			resp.Workspaces[i].ActiveMembers = &count
			if lastDay[i] != "" {
				day := lastDay[i]
				resp.Workspaces[i].LastActiveOn = &day
			}
		}
	}
	return resp
}
