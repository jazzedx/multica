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

// Member activity (VERT-FEAT-15): how much the people of one workspace use
// chat and issues, for its owners and admins. It counts actions that left a
// row behind; opening a page leaves none, so page views are not part of it.

const (
	memberActivityDefaultDays = 30
	memberActivityMaxDays     = 90
)

// memberActivityStatementTimeout bounds each measure's query on its own.
const memberActivityStatementTimeout = 10 * time.Second

// MemberActivityCounts holds one count per measure. Nil means the measure
// could not be read, which clients must show as unavailable and never as zero.
type MemberActivityCounts struct {
	ChatsStarted  *int64 `json:"chats_started"`
	MessagesSent  *int64 `json:"messages_sent"`
	IssuesCreated *int64 `json:"issues_created"`
	Comments      *int64 `json:"comments"`
}

type MemberActivityTotals struct {
	// Members is the size of the roster, active or not.
	Members int64 `json:"members"`
	// ActiveMembers needs every measure: with one missing it would be too low.
	ActiveMembers *int64 `json:"active_members"`
	MemberActivityCounts
	// GroupChannelMessages came in from group channels. Who wrote them is not
	// stored, so they are in no member's count and not in MessagesSent.
	GroupChannelMessages *int64 `json:"group_channel_messages"`
}

type MemberActivityDay struct {
	Date          string `json:"date"`
	ActiveMembers *int64 `json:"active_members"`
}

type MemberActivityPerson struct {
	UserID    string  `json:"user_id"`
	Name      string  `json:"name"`
	AvatarURL *string `json:"avatar_url"`
	// LastActiveOn is the last day in the period with a counted action. Nil
	// also when active days are unavailable; totals.active_members tells.
	LastActiveOn *string `json:"last_active_on"`
	MemberActivityCounts
}

type MemberActivityResponse struct {
	Days        int                    `json:"days"`
	Timezone    string                 `json:"timezone"`
	From        string                 `json:"from"`
	To          string                 `json:"to"`
	GeneratedAt string                 `json:"generated_at"`
	Totals      MemberActivityTotals   `json:"totals"`
	Daily       []MemberActivityDay    `json:"daily"`
	Members     []MemberActivityPerson `json:"members"`
}

// memberActivityCount is one person's count of one measure on one day.
type memberActivityCount struct {
	userID    string
	day       string
	fromGroup bool
	total     int64
}

// memberActivityMeasure is one measure's outcome: its rows, or why it failed.
type memberActivityMeasure struct {
	rows []memberActivityCount
	err  error
}

type memberActivityMeasures struct {
	chats, messages, issues, comments memberActivityMeasure
}

// GetDashboardMemberActivity serves GET /api/dashboard/member-activity.
// Owners and admins only; the route also refuses machine credentials.
func (h *Handler) GetDashboardMemberActivity(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	member, ok := h.requireWorkspaceRole(w, r, workspaceID, "workspace not found", "owner", "admin")
	if !ok {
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
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}
	people, err := h.Queries.ListMemberActivityPeople(r.Context(), member.WorkspaceID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("member activity roster unavailable", append(logger.RequestAttrs(r), "workspace_id", workspaceID, "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load member activity")
		return
	}

	tz := h.resolveViewingTZ(r)
	loc := loadViewingLocation(tz)
	now := dayWindowNow()
	since := sinceFromDays(now, days-1, loc)
	measures := h.loadMemberActivityMeasures(r.Context(), memberActivityWindow{
		workspaceID: member.WorkspaceID, tz: tz, hidden: hidden.Param(),
		since: pgtype.Timestamptz{Time: since, Valid: true},
		until: pgtype.Timestamptz{Time: now, Valid: true},
	})
	if err := r.Context().Err(); err != nil && writeQueryCancellation(w, r, err) {
		return
	}
	for name, err := range map[string]error{
		"chats_started": measures.chats.err, "messages_sent": measures.messages.err,
		"issues_created": measures.issues.err, "comments": measures.comments.err,
	} {
		if err != nil {
			slog.Warn("member activity measure unavailable", append(logger.RequestAttrs(r), "workspace_id", workspaceID, "measure", name, "error", err)...)
		}
	}

	dates := make([]string, days)
	for i := range dates {
		dates[i] = since.AddDate(0, 0, i).Format(time.DateOnly)
	}
	resp := buildMemberActivity(people, dates, measures)
	resp.Timezone = tz
	resp.GeneratedAt = now.UTC().Format(time.RFC3339)
	writeJSON(w, http.StatusOK, resp)
}

type memberActivityWindow struct {
	workspaceID  pgtype.UUID
	tz           string
	hidden       []pgtype.UUID
	since, until pgtype.Timestamptz
}

// loadMemberActivityMeasures reads the four measures side by side, each in its
// own transaction, so one that fails or times out leaves the others standing.
func (h *Handler) loadMemberActivityMeasures(ctx context.Context, win memberActivityWindow) memberActivityMeasures {
	var out memberActivityMeasures
	var wg sync.WaitGroup
	read := func(dst *memberActivityMeasure, query func(context.Context, pgx.Tx) ([]memberActivityCount, error)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			dst.rows, dst.err = h.readMemberActivity(ctx, memberActivityStatementTimeout, query)
		}()
	}
	read(&out.chats, func(ctx context.Context, tx pgx.Tx) ([]memberActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).CountMemberActivityChats(ctx, db.CountMemberActivityChatsParams{
			WorkspaceID: win.workspaceID, Tz: win.tz, Since: win.since, Until: win.until, HiddenProjectIds: win.hidden,
		})
		return mapMemberActivity(rows, func(r db.CountMemberActivityChatsRow) memberActivityCount {
			return memberActivityCount{userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	read(&out.messages, func(ctx context.Context, tx pgx.Tx) ([]memberActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).CountMemberActivityMessages(ctx, db.CountMemberActivityMessagesParams{
			WorkspaceID: win.workspaceID, Tz: win.tz, Since: win.since, Until: win.until, HiddenProjectIds: win.hidden,
		})
		return mapMemberActivity(rows, func(r db.CountMemberActivityMessagesRow) memberActivityCount {
			return memberActivityCount{userID: uuidToString(r.UserID), day: r.Day, fromGroup: r.FromGroup, total: r.Total}
		}), err
	})
	read(&out.issues, func(ctx context.Context, tx pgx.Tx) ([]memberActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).CountMemberActivityIssues(ctx, db.CountMemberActivityIssuesParams{
			WorkspaceID: win.workspaceID, Tz: win.tz, Since: win.since, Until: win.until, HiddenProjectIds: win.hidden,
		})
		return mapMemberActivity(rows, func(r db.CountMemberActivityIssuesRow) memberActivityCount {
			return memberActivityCount{userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	read(&out.comments, func(ctx context.Context, tx pgx.Tx) ([]memberActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).CountMemberActivityComments(ctx, db.CountMemberActivityCommentsParams{
			WorkspaceID: win.workspaceID, Tz: win.tz, Since: win.since, Until: win.until, HiddenProjectIds: win.hidden,
		})
		return mapMemberActivity(rows, func(r db.CountMemberActivityCommentsRow) memberActivityCount {
			return memberActivityCount{userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	wg.Wait()
	return out
}

func mapMemberActivity[T any](rows []T, convert func(T) memberActivityCount) []memberActivityCount {
	out := make([]memberActivityCount, len(rows))
	for i, row := range rows {
		out[i] = convert(row)
	}
	return out
}

// readMemberActivity runs one measure in a read-only transaction with its own
// statement timeout. SET LOCAL ends with the transaction, so neither setting
// follows the connection back to the pool.
func (h *Handler) readMemberActivity(
	ctx context.Context,
	timeout time.Duration,
	query func(context.Context, pgx.Tx) ([]memberActivityCount, error),
) ([]memberActivityCount, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin member activity tx: %w", err)
	}
	// Nothing is written, so the transaction always ends in a rollback.
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := tx.Exec(ctx, fmt.Sprintf("SET LOCAL statement_timeout = %d", timeout.Milliseconds())); err != nil {
		return nil, fmt.Errorf("set member activity statement_timeout: %w", err)
	}
	if _, err := tx.Exec(ctx, "SET LOCAL transaction_read_only = on"); err != nil {
		return nil, fmt.Errorf("set member activity transaction_read_only: %w", err)
	}
	return query(ctx, tx)
}

// buildMemberActivity folds the measures into the response. dates are the
// period's days in order. Only people in the roster are counted.
func buildMemberActivity(people []db.ListMemberActivityPeopleRow, dates []string, m memberActivityMeasures) MemberActivityResponse {
	resp := MemberActivityResponse{
		Days: len(dates), From: dates[0], To: dates[len(dates)-1],
		Totals:  MemberActivityTotals{Members: int64(len(people))},
		Daily:   make([]MemberActivityDay, len(dates)),
		Members: make([]MemberActivityPerson, len(people)),
	}
	index := make(map[string]int, len(people))
	for i, p := range people {
		id := uuidToString(p.UserID)
		index[id] = i
		resp.Members[i] = MemberActivityPerson{UserID: id, Name: p.Name, AvatarURL: textToPtr(p.AvatarUrl)}
	}

	activeOn := make(map[string]map[string]struct{}, len(dates))
	lastDay := make([]string, len(people))
	complete := true
	tally := func(measure memberActivityMeasure, field func(*MemberActivityCounts) **int64) {
		if measure.err != nil {
			complete = false
			return
		}
		total := new(int64)
		*field(&resp.Totals.MemberActivityCounts) = total
		for i := range resp.Members {
			*field(&resp.Members[i].MemberActivityCounts) = new(int64)
		}
		for _, row := range measure.rows {
			i, known := index[row.userID]
			if !known || row.fromGroup {
				continue
			}
			*total += row.total
			**field(&resp.Members[i].MemberActivityCounts) += row.total
			if activeOn[row.day] == nil {
				activeOn[row.day] = map[string]struct{}{}
			}
			activeOn[row.day][row.userID] = struct{}{}
			lastDay[i] = max(lastDay[i], row.day)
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
	for i, date := range dates {
		resp.Daily[i].Date = date
		if complete {
			active := int64(len(activeOn[date]))
			resp.Daily[i].ActiveMembers = &active
		}
	}
	if complete {
		var active int64
		for i, day := range lastDay {
			if day != "" {
				active++
				resp.Members[i].LastActiveOn = &day
			}
		}
		resp.Totals.ActiveMembers = &active
	}
	return resp
}
