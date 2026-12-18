package handler

import (
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Admin chat history (VTX-94): a workspace owner/admin can browse every
// member's conversations, not only their own. The owner-facing endpoints stay
// strictly creator-scoped; these two read paths are the only way to reach
// another member's transcripts, and both are gated on the workspace role.
//
// Filtering vocabulary (all optional, all server-side):
//   - user=all (default) | me | <member uuid>
//   - from / to: an RFC3339 timestamp, or a bare YYYY-MM-DD date (UTC day
//     bounds). The window applies to the conversation's last activity, so a
//     long thread answered today falls inside "today".
//   - q: a keyword matched against the session title and every message body,
//     case-insensitively and on substrings.
//
// A private agent's conversation is included: the point of the surface is
// oversight, and an admin already manages every agent in the workspace.

const (
	adminChatSessionsDefaultLimit = 50
	adminChatSessionsMaxLimit     = 200
	adminChatMessagesDefaultLimit = 200
	adminChatMessagesMaxLimit     = 500
	adminChatQueryMaxRunes        = 200
	adminChatSnippetRunes         = 160
)

// AdminChatSessionResponse is one row of the admin chat browser: the session,
// who owns it, which agent answered, and — when a keyword filter is active —
// the first message that matched, so the reader can see why a row is listed.
type AdminChatSessionResponse struct {
	ID             string           `json:"id"`
	WorkspaceID    string           `json:"workspace_id"`
	AgentID        string           `json:"agent_id"`
	AgentName      string           `json:"agent_name"`
	CreatorID      string           `json:"creator_id"`
	CreatorName    string           `json:"creator_name"`
	CreatorEmail   string           `json:"creator_email"`
	ProjectID      *string          `json:"project_id"`
	Title          string           `json:"title"`
	Status         string           `json:"status"`
	MessageCount   int              `json:"message_count"`
	LastMessage    *ChatLastMessage `json:"last_message"`
	LastActivityAt string           `json:"last_activity_at"`
	MatchSnippet   *string          `json:"match_snippet"`
	MatchRole      string           `json:"match_role,omitempty"`
	MatchAt        *string          `json:"match_at,omitempty"`
	CreatedAt      string           `json:"created_at"`
	UpdatedAt      string           `json:"updated_at"`
}

// AdminChatUserCount is one user-filter option's review workload: how many
// conversations that member owns under the filter's time window and keyword.
// The user filter itself is excluded, so every option in the dropdown can
// carry a count while one of them is selected.
type AdminChatUserCount struct {
	UserID string `json:"user_id"`
	Count  int    `json:"count"`
}

// AdminChatSessionListResponse carries the page plus the filtered total, so
// the client can render "N conversations" and a pager without a second call.
type AdminChatSessionListResponse struct {
	Sessions []AdminChatSessionResponse `json:"sessions"`
	Total    int                        `json:"total"`
	Limit    int                        `json:"limit"`
	Offset   int                        `json:"offset"`
	// UserCounts is the per-user facet for the dropdown; empty when the facet
	// query failed, which leaves the filter usable and only loses the counts.
	// Only the first page (offset 0) carries it.
	UserCounts []AdminChatUserCount `json:"user_counts"`
}

// AdminChatTranscriptResponse is one session's transcript as the admin reader
// sees it: oldest-first so it renders top-to-bottom like the chat surface.
// Total and the header's creator and agent names are filled on the newest page
// (no cursor) only; older pages leave them zero.
type AdminChatTranscriptResponse struct {
	Session     AdminChatSessionResponse `json:"session"`
	Messages    []ChatMessageResponse    `json:"messages"`
	Total       int                      `json:"total"`
	HasMore     bool                     `json:"has_more"`
	OldestFirst bool                     `json:"oldest_first"`
	// NextCursor is the oldest returned row at full precision, set only when
	// HasMore. Clients must page with it rather than with a message's
	// created_at, which is serialized at whole seconds and would skip older
	// rows that share the boundary row's second.
	NextCursor *ChatMessagesCursorResponse `json:"next_cursor,omitempty"`
}

// ListAdminChatSessions — GET /api/chat/admin/sessions
func (h *Handler) ListAdminChatSessions(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	if _, ok := h.requireWorkspaceRole(w, r, workspaceID, "workspace not found", "owner", "admin"); !ok {
		return
	}
	if !requireHumanChatReader(w, r) {
		return
	}
	filter, err := parseAdminChatFilter(r, userID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	rows, err := h.Queries.ListAdminChatSessions(r.Context(), db.ListAdminChatSessionsParams{
		SearchPattern: filter.searchPattern,
		WorkspaceID:   parseUUID(workspaceID),
		CreatorID:     filter.creatorID,
		FromTime:      filter.from,
		ToTime:        filter.to,
		PageLimit:     filter.limit,
		PageOffset:    filter.offset,
	})
	if err != nil {
		slog.Warn("list admin chat sessions failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to list chat sessions")
		return
	}

	resp := AdminChatSessionListResponse{
		Sessions:   make([]AdminChatSessionResponse, 0, len(rows)),
		Limit:      int(filter.limit),
		Offset:     int(filter.offset),
		UserCounts: make([]AdminChatUserCount, 0),
	}
	for _, row := range rows {
		resp.Total = int(row.TotalCount)
		session := adminChatSessionResponse(row)
		if row.MatchContent != "" && filter.rawQuery != "" {
			snippet := chatSearchSnippet(row.MatchContent, filter.rawQuery)
			session.MatchSnippet = &snippet
			session.MatchRole = row.MatchRole
			session.MatchAt = timestampToPtr(row.MatchAt)
		}
		resp.Sessions = append(resp.Sessions, session)
	}
	// The facet describes the whole filter, not a page, and repeats the full
	// keyword scan; clients read it from the first page, so later pages skip it.
	if filter.offset == 0 {
		resp.UserCounts = h.adminChatUserCounts(r, workspaceID, filter)
	}
	writeJSON(w, http.StatusOK, resp)
}

// adminChatUserCounts is the dropdown facet: conversations per owner under the
// active time and keyword filters, ignoring the user scope itself. A failure
// only drops the counts — the browser stays usable — so it is logged, not
// returned.
func (h *Handler) adminChatUserCounts(r *http.Request, workspaceID string, filter adminChatFilter) []AdminChatUserCount {
	rows, err := h.Queries.CountAdminChatSessionsByCreator(r.Context(), db.CountAdminChatSessionsByCreatorParams{
		WorkspaceID:   parseUUID(workspaceID),
		FromTime:      filter.from,
		ToTime:        filter.to,
		SearchPattern: filter.searchPattern,
	})
	if err != nil {
		slog.Warn("count admin chat sessions by creator failed", append(logger.RequestAttrs(r), "error", err)...)
		return []AdminChatUserCount{}
	}
	out := make([]AdminChatUserCount, 0, len(rows))
	for _, row := range rows {
		out = append(out, AdminChatUserCount{
			UserID: uuidToString(row.CreatorID),
			Count:  int(row.SessionCount),
		})
	}
	return out
}

// GetAdminChatSessionMessages — GET /api/chat/admin/sessions/{sessionId}/messages
// Reads another member's transcript. Paged newest-first internally (the same
// (created_at, id) cursor the owner-facing endpoint uses, so "load earlier"
// pages backwards without duplicating rows at equal timestamps) and returned
// oldest-first for display.
func (h *Handler) GetAdminChatSessionMessages(w http.ResponseWriter, r *http.Request) {
	_, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	if _, ok := h.requireWorkspaceRole(w, r, workspaceID, "workspace not found", "owner", "admin"); !ok {
		return
	}
	if !requireHumanChatReader(w, r) {
		return
	}
	sessionID := chi.URLParam(r, "sessionId")
	sessionUUID, ok := parseUUIDOrBadRequest(w, sessionID, "chat session id")
	if !ok {
		return
	}
	workspaceUUID := parseUUID(workspaceID)

	session, err := h.Queries.GetChatSessionInWorkspace(r.Context(), db.GetChatSessionInWorkspaceParams{
		ID:          sessionUUID,
		WorkspaceID: workspaceUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "chat session not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load chat session")
		return
	}

	limit, beforeCreatedAt, beforeID, err := parseAdminChatMessagesParams(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	messages, err := h.Queries.ListAdminChatSessionMessages(r.Context(), db.ListAdminChatSessionMessagesParams{
		ChatSessionID:   sessionUUID,
		WorkspaceID:     workspaceUUID,
		BeforeCreatedAt: beforeCreatedAt,
		BeforeID:        beforeID,
		// One lookahead row tells a full last page from a page with more
		// behind it.
		PageLimit: limit + 1,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list chat messages")
		return
	}
	// The header (total, creator and agent names) is read from the newest
	// page only; "load earlier" pages skip the count and the lookups.
	firstPage := !beforeCreatedAt.Valid
	var total int32
	if firstPage {
		total, err = h.Queries.CountAdminChatSessionMessages(r.Context(), db.CountAdminChatSessionMessagesParams{
			ChatSessionID: sessionUUID,
			WorkspaceID:   workspaceUUID,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to count chat messages")
			return
		}
	}

	hasMore := int32(len(messages)) > limit
	if hasMore {
		messages = messages[:limit]
	}
	var nextCursor *ChatMessagesCursorResponse
	if hasMore && len(messages) > 0 {
		oldest := messages[len(messages)-1]
		nextCursor = &ChatMessagesCursorResponse{
			CreatedAt: oldest.CreatedAt.Time.Format(time.RFC3339Nano),
			ID:        uuidToString(oldest.ID),
		}
	}

	// The query returns newest-first for stable cursor paging; the reader wants
	// the conversation top-to-bottom, so emit in reverse.
	out := make([]ChatMessageResponse, 0, len(messages))
	ids := make([]pgtype.UUID, len(messages))
	for i := len(messages) - 1; i >= 0; i-- {
		ids[len(messages)-1-i] = messages[i].ID
	}
	attachments := h.groupChatMessageAttachments(r.Context(), workspaceID, ids)
	for i := len(messages) - 1; i >= 0; i-- {
		out = append(out, chatMessageToResponse(messages[i], attachments[uuidToString(messages[i].ID)]))
	}

	var creator db.User
	var agent db.Agent
	if firstPage {
		// A failed lookup only blanks a name in the header, so it is logged
		// rather than failing the transcript.
		if creator, err = h.Queries.GetUser(r.Context(), session.CreatorID); err != nil {
			slog.Warn("admin chat transcript: load creator failed", append(logger.RequestAttrs(r), "error", err, "chat_session_id", sessionID)...)
		}
		if agent, err = h.Queries.GetAgent(r.Context(), session.AgentID); err != nil {
			slog.Warn("admin chat transcript: load agent failed", append(logger.RequestAttrs(r), "error", err, "chat_session_id", sessionID)...)
		}
	}

	writeJSON(w, http.StatusOK, AdminChatTranscriptResponse{
		Session:     adminChatSessionDetail(session, creator, agent, total, beforeCreatedAt),
		Messages:    out,
		Total:       int(total),
		HasMore:     hasMore,
		OldestFirst: true,
		NextCursor:  nextCursor,
	})
}

// requireHumanChatReader refuses a task token. Everywhere else a task token
// speaks for its originator, but reading the whole workspace's conversations
// is oversight, not the owner's own work: an agent must not be able to page
// through its admin owner's colleagues' chats with a borrowed identity.
func requireHumanChatReader(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("X-Actor-Source") == "task_token" {
		writeError(w, http.StatusForbidden, "chat history requires a human session")
		return false
	}
	return true
}

type adminChatFilter struct {
	creatorID     pgtype.UUID
	from          pgtype.Timestamptz
	to            pgtype.Timestamptz
	searchPattern pgtype.Text
	rawQuery      string
	limit         int32
	offset        int32
}

func parseAdminChatFilter(r *http.Request, userID string) (adminChatFilter, error) {
	q := r.URL.Query()
	filter := adminChatFilter{limit: adminChatSessionsDefaultLimit}

	switch raw := strings.TrimSpace(q.Get("user")); raw {
	case "", "all":
	case "me":
		uid, err := util.ParseUUID(userID)
		if err != nil {
			return filter, errors.New("invalid user filter")
		}
		filter.creatorID = uid
	default:
		uid, err := util.ParseUUID(raw)
		if err != nil {
			return filter, errors.New("invalid user filter")
		}
		filter.creatorID = uid
	}

	from, err := parseAdminChatBound(q.Get("from"), false)
	if err != nil {
		return filter, err
	}
	to, err := parseAdminChatBound(q.Get("to"), true)
	if err != nil {
		return filter, err
	}
	if from.Valid && to.Valid && from.Time.After(to.Time) {
		return filter, errors.New("invalid time range")
	}
	filter.from, filter.to = from, to

	if keyword := strings.TrimSpace(q.Get("q")); keyword != "" {
		keyword = truncateRunes(keyword, adminChatQueryMaxRunes)
		filter.rawQuery = keyword
		filter.searchPattern = pgtype.Text{String: "%" + escapeLikePattern(keyword) + "%", Valid: true}
	}

	if raw := q.Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > adminChatSessionsMaxLimit {
			return filter, errors.New("invalid limit")
		}
		filter.limit = int32(parsed)
	}
	if raw := q.Get("offset"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 {
			return filter, errors.New("invalid offset")
		}
		filter.offset = int32(parsed)
	}
	return filter, nil
}

// parseAdminChatBound accepts an RFC3339 timestamp or a bare YYYY-MM-DD date.
// A date on the lower bound is its midnight UTC; on the upper bound it is the
// whole day, so "to=today" includes everything that happened today.
func parseAdminChatBound(raw string, upper bool) (pgtype.Timestamptz, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return pgtype.Timestamptz{}, nil
	}
	if day, err := time.Parse("2006-01-02", raw); err == nil {
		if upper {
			day = day.Add(24*time.Hour - time.Nanosecond)
		}
		return pgtype.Timestamptz{Time: day.UTC(), Valid: true}, nil
	}
	ts, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return pgtype.Timestamptz{}, errors.New("invalid time bound")
	}
	return pgtype.Timestamptz{Time: ts, Valid: true}, nil
}

func parseAdminChatMessagesParams(r *http.Request) (int32, pgtype.Timestamptz, pgtype.UUID, error) {
	limit := int32(adminChatMessagesDefaultLimit)
	if raw := r.URL.Query().Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > adminChatMessagesMaxLimit {
			return 0, pgtype.Timestamptz{}, pgtype.UUID{}, errors.New("invalid limit")
		}
		limit = int32(parsed)
	}
	rawCreatedAt := r.URL.Query().Get("before_created_at")
	rawID := r.URL.Query().Get("before_id")
	if rawCreatedAt == "" && rawID == "" {
		return limit, pgtype.Timestamptz{}, pgtype.UUID{}, nil
	}
	if rawCreatedAt == "" || rawID == "" {
		return 0, pgtype.Timestamptz{}, pgtype.UUID{}, errors.New("invalid cursor")
	}
	beforeTime, err := time.Parse(time.RFC3339Nano, rawCreatedAt)
	if err != nil {
		return 0, pgtype.Timestamptz{}, pgtype.UUID{}, errors.New("invalid cursor")
	}
	beforeID, err := util.ParseUUID(rawID)
	if err != nil {
		return 0, pgtype.Timestamptz{}, pgtype.UUID{}, errors.New("invalid cursor")
	}
	return limit, pgtype.Timestamptz{Time: beforeTime, Valid: true}, beforeID, nil
}

// chatSearchSnippet shows where the keyword hit: a window of whole runes
// around the first case-insensitive match, ellipsized on either side.
func chatSearchSnippet(content, keyword string) string {
	// Match on content itself: lowercasing can change a rune's byte length
	// (U+023A grows, U+212A KELVIN SIGN shrinks), so an offset found in a
	// lowercased copy does not index the original.
	loc := regexp.MustCompile("(?i)" + regexp.QuoteMeta(keyword)).FindStringIndex(content)
	if loc == nil {
		return truncateRunes(content, adminChatSnippetRunes)
	}
	start := loc[0] - adminChatSnippetRunes/2
	if start < 0 {
		start = 0
	}
	end := loc[1] + adminChatSnippetRunes/2
	if end > len(content) {
		end = len(content)
	}
	// Back off to rune boundaries so a multi-byte character is never split.
	for start > 0 && !utf8RuneStart(content[start]) {
		start--
	}
	for end < len(content) && !utf8RuneStart(content[end]) {
		end++
	}
	snippet := content[start:end]
	if start > 0 {
		snippet = "…" + snippet
	}
	if end < len(content) {
		snippet += "…"
	}
	return strings.TrimSpace(snippet)
}

func utf8RuneStart(b byte) bool { return b&0xC0 != 0x80 }

func adminChatSessionResponse(row db.ListAdminChatSessionsRow) AdminChatSessionResponse {
	return AdminChatSessionResponse{
		ID:             uuidToString(row.ID),
		WorkspaceID:    uuidToString(row.WorkspaceID),
		AgentID:        uuidToString(row.AgentID),
		AgentName:      row.AgentName,
		CreatorID:      uuidToString(row.CreatorID),
		CreatorName:    row.CreatorName,
		CreatorEmail:   row.CreatorEmail,
		ProjectID:      uuidToPtr(row.ProjectID),
		Title:          row.Title,
		Status:         row.Status,
		MessageCount:   int(row.MessageCount),
		LastMessage:    buildChatLastMessage(row.LastMessageAt, row.LastMessageContent, row.LastMessageRole, pgtype.Text{}, ""),
		LastActivityAt: timestampToString(row.LastActivityAt),
		CreatedAt:      timestampToString(row.CreatedAt),
		UpdatedAt:      timestampToString(row.UpdatedAt),
	}
}

// adminChatSessionDetail hydrates the transcript header without re-running the
// list query. beforeCreatedAt is the transcript's cursor, which says nothing
// about counts; only the first page carries the true total.
func adminChatSessionDetail(session db.ChatSession, creator db.User, agent db.Agent, total int32, _ pgtype.Timestamptz) AdminChatSessionResponse {
	return AdminChatSessionResponse{
		ID:           uuidToString(session.ID),
		WorkspaceID:  uuidToString(session.WorkspaceID),
		AgentID:      uuidToString(session.AgentID),
		AgentName:    agent.Name,
		CreatorID:    uuidToString(session.CreatorID),
		CreatorName:  creator.Name,
		CreatorEmail: creator.Email,
		ProjectID:    uuidToPtr(session.ProjectID),
		Title:        session.Title,
		Status:       session.Status,
		MessageCount: int(total),
		CreatedAt:    timestampToString(session.CreatedAt),
		UpdatedAt:    timestampToString(session.UpdatedAt),
	}
}
