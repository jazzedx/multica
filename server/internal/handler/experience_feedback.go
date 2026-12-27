package handler

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

var experienceFeedbackDisplayIDRe = regexp.MustCompile(`(?i)^(VERT-BUG|VERT-IMPROVE|VERT-FEAT)-(\d+)$`)

var experienceFeedbackTypePrefix = map[string]string{
	"problem":      "VERT-BUG",
	"optimization": "VERT-IMPROVE",
	"requirement":  "VERT-FEAT",
}

var experienceFeedbackPrefixType = map[string]string{
	"VERT-BUG":     "problem",
	"VERT-IMPROVE": "optimization",
	"VERT-FEAT":    "requirement",
}

func (h *Handler) requireExperienceFeedbackV1(w http.ResponseWriter, r *http.Request) bool {
	if !featureflags.ExperienceFeedbackV1Enabled(r.Context(), h.FeatureFlags) {
		writeError(w, http.StatusNotFound, "not found")
		return false
	}
	return true
}

func experienceFeedbackDisplayID(typeKey string, number int32) string {
	prefix := experienceFeedbackTypePrefix[typeKey]
	if prefix == "" {
		prefix = "VERT-FEED"
	}
	return prefix + "-" + strconv.Itoa(int(number))
}

func (h *Handler) loadExperienceFeedbackForMember(
	w http.ResponseWriter,
	r *http.Request,
	wsUUID pgtype.UUID,
	ref string,
) (db.ExperienceFeedback, bool) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		writeError(w, http.StatusBadRequest, "feedback id required")
		return db.ExperienceFeedback{}, false
	}
	if id, err := util.ParseUUID(ref); err == nil {
		row, err := h.Queries.GetExperienceFeedbackByID(r.Context(), db.GetExperienceFeedbackByIDParams{
			WorkspaceID: wsUUID,
			ID:          id,
		})
		if err != nil {
			writeError(w, http.StatusNotFound, "feedback not found")
			return db.ExperienceFeedback{}, false
		}
		return row, true
	}
	m := experienceFeedbackDisplayIDRe.FindStringSubmatch(ref)
	if m == nil {
		writeError(w, http.StatusBadRequest, "invalid feedback id")
		return db.ExperienceFeedback{}, false
	}
	typeKey := experienceFeedbackPrefixType[strings.ToUpper(m[1])]
	if typeKey == "" {
		writeError(w, http.StatusBadRequest, "invalid feedback id")
		return db.ExperienceFeedback{}, false
	}
	num, err := strconv.ParseInt(m[2], 10, 32)
	if err != nil || num < 1 {
		writeError(w, http.StatusBadRequest, "invalid feedback id")
		return db.ExperienceFeedback{}, false
	}
	row, err := h.Queries.GetExperienceFeedbackByTypeNumber(r.Context(), db.GetExperienceFeedbackByTypeNumberParams{
		WorkspaceID: wsUUID,
		TypeKey:     typeKey,
		Number:      int32(num),
	})
	if err != nil {
		writeError(w, http.StatusNotFound, "feedback not found")
		return db.ExperienceFeedback{}, false
	}
	return row, true
}

func isExperienceFeedbackAdmin(role string) bool {
	return role == "owner" || role == "admin"
}

// hubSlugForVisitor returns the hub's slug when the viewer is a hub member
// browsing from another workspace, and "" otherwise.
func hubSlugForVisitor(acc experienceFeedbackAccess) string {
	if acc.hubEnabled && acc.seesHub() && !acc.isHub {
		return acc.hubSlug
	}
	return ""
}

// experienceFeedbackCanTriage reports whether the viewer may use 「待受理」,
// the intake queue: managers of the hub, or without a hub the workspace's
// owners and admins. The list and the summary share it so they cannot drift.
func experienceFeedbackCanTriage(acc experienceFeedbackAccess, role string) bool {
	if !acc.hubEnabled {
		return isExperienceFeedbackAdmin(role)
	}
	return acc.canManage()
}

type ExperienceFeedbackHandlerView struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ExperienceFeedbackLinkedIssueView struct {
	Status         string `json:"status"`
	StatusCategory string `json:"status_category"`
	StatusName     string `json:"status_name,omitempty"`
	ID             string `json:"id"`
	Identifier     string `json:"identifier"`
	// Assignee names the linked task's current owner (member, agent or squad),
	// so the list can show who works on the task without a second lookup.
	AssigneeType string `json:"assignee_type,omitempty"`
	AssigneeID   string `json:"assignee_id,omitempty"`
	AssigneeName string `json:"assignee_name,omitempty"`
	// ReadOnly marks a task of another workspace that the viewer may inspect
	// but not open or change (VTX-452).
	ReadOnly bool `json:"read_only,omitempty"`
}

type ExperienceFeedbackPermissions struct {
	CanAccept   bool `json:"can_accept"`
	CanAssign   bool `json:"can_assign"`
	CanHandover bool `json:"can_handover"`
	CanVerify   bool `json:"can_verify"`
	CanEdit     bool `json:"can_edit"`
	CanDelete   bool `json:"can_delete"`
	// CanLink allows linking, adding and removing tasks (issues of the
	// workspace that stores the feedback).
	CanLink bool `json:"can_link"`
}

// ExperienceFeedbackTransitionOption is one status the list's workflow column
// can move this feedback to for the current viewer.
type ExperienceFeedbackTransitionOption struct {
	ToStatus string `json:"to_status"`
	Action   string `json:"action"`
}

// ExperienceFeedbackSourceWorkspaceView names the workspace a feedback was
// submitted from when it differs from the hub that stores it.
type ExperienceFeedbackSourceWorkspaceView struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Slug string `json:"slug"`
}

type ExperienceFeedbackListItem struct {
	LinkedIssues []ExperienceFeedbackLinkedIssueView `json:"linked_issues,omitempty"`
	ID           string                              `json:"id"`
	DisplayID    string                              `json:"display_id"`
	TypeKey      string                              `json:"type_key"`
	Title        string                              `json:"title"`
	SceneKey     string                              `json:"scene_key"`
	Status       string                              `json:"status"`
	CreatedAt    string                              `json:"created_at"`
	UpdatedAt    string                              `json:"updated_at"`
	// StatusChangedAt is when the feedback entered its current status; empty
	// when the history does not say.
	StatusChangedAt string                                 `json:"status_changed_at,omitempty"`
	Reporter        ExperienceFeedbackHandlerView          `json:"reporter"`
	Handler         *ExperienceFeedbackHandlerView         `json:"handler"`
	LinkedIssue     *ExperienceFeedbackLinkedIssueView     `json:"linked_issue"`
	SourceWorkspace *ExperienceFeedbackSourceWorkspaceView `json:"source_workspace"`
	URL             string                                 `json:"url"`
	CommentCount    int                                    `json:"comment_count"`
	Permissions     ExperienceFeedbackPermissions          `json:"permissions"`
	Transitions     []ExperienceFeedbackTransitionOption   `json:"transitions"`
}

// ExperienceFeedbackSourceView is one option of the hub's 「来源」 filter: a
// workspace that submitted feedback, with how many items it submitted.
type ExperienceFeedbackSourceView struct {
	WorkspaceID string `json:"workspace_id"`
	Name        string `json:"name"`
	Slug        string `json:"slug"`
	Count       int64  `json:"count"`
}

type ExperienceFeedbackSummaryResponse struct {
	All             int64                          `json:"all"`
	AcceptedBucket  int64                          `json:"accepted_bucket"`
	ClosedBucket    int64                          `json:"closed_bucket"`
	PendingForAdmin int64                          `json:"pending_for_admin"`
	NeedsVerifyMine int64                          `json:"needs_verify_for_reporter"`
	Sources         []ExperienceFeedbackSourceView `json:"sources"`
	// CanManage tells the web whether the viewer may open the 「待受理」
	// intake queue, so it never offers a view the list would refuse.
	CanManage bool `json:"can_manage"`
	// HubWorkspaceSlug names the hub for a hub member browsing from another
	// workspace, where nothing can be managed, so the web can link there.
	HubWorkspaceSlug string `json:"hub_workspace_slug,omitempty"`
	// PollChanges asks the web to refresh feedback periodically. Writes
	// publish feedback:changed only to the request, hub and source
	// workspaces, yet outside the hub the viewer also sees feedback whose
	// changes reach none of those: their own reports from other workspaces
	// and, for a hub member, the whole hub.
	PollChanges bool `json:"poll_changes"`
}

// experienceFeedbackListFilters resolves the list query into column filters.
// ok is false when the caller asked for a view their role may not use, so the
// handler can answer 403 instead of silently falling back to the whole list.
type experienceFeedbackFilter struct {
	TypeKey           pgtype.Text
	SceneKey          pgtype.Text
	TypeKeys          []string
	SubmitterIDs      []pgtype.UUID
	AssigneeIDs       []pgtype.UUID
	IncludeUnassigned bool
	StatusIn          []string
	// LinkedIssueStatuses narrows to feedback whose primary or additional
	// linked task currently has one of these issue status keys. It is the
	// 关联任务号 column filter; it never contributes to the other filters.
	LinkedIssueStatuses []string
	// LinkedIssueID narrows to feedback linked to one task, primary or
	// additional; the issue page uses it to show the feedback it serves.
	LinkedIssueID pgtype.UUID
	CreatedFrom   pgtype.Timestamptz
	CreatedTo     pgtype.Timestamptz
	// SourceWorkspaceID narrows to one submitting workspace; only hub
	// members may set it, everyone else has it ignored.
	SourceWorkspaceID pgtype.UUID
	// VisibleWorkspaceID/VisibleUserID restrict non-hub viewers to feedback
	// sourced from their workspace or reported by them.
	VisibleWorkspaceID pgtype.UUID
	VisibleUserID      pgtype.UUID
}

func splitCSV(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if v := strings.TrimSpace(part); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func parseFeedbackTime(raw string, endOfDay bool) pgtype.Timestamptz {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return pgtype.Timestamptz{}
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return pgtype.Timestamptz{Time: t, Valid: true}
		}
	}
	if t, err := time.Parse("2006-01-02", raw); err == nil {
		if endOfDay {
			t = t.AddDate(0, 0, 1)
		}
		return pgtype.Timestamptz{Time: t, Valid: true}
	}
	return pgtype.Timestamptz{}
}

// experienceFeedbackMaxPageSize is the largest list page the server returns.
const experienceFeedbackMaxPageSize = 50

func experienceFeedbackListFilters(r *http.Request, viewerUserID string, admin, allowSource bool) (experienceFeedbackFilter, bool) {
	q := r.URL.Query()
	f := experienceFeedbackFilter{}
	if tk := strings.TrimSpace(q.Get("type_key")); tk != "" {
		f.TypeKey = pgtype.Text{String: tk, Valid: true}
	}
	if sk := strings.TrimSpace(q.Get("scene_key")); sk != "" {
		f.SceneKey = pgtype.Text{String: sk, Valid: true}
	}
	f.TypeKeys = splitCSV(q.Get("type_keys"))
	f.CreatedFrom = parseFeedbackTime(q.Get("created_from"), false)
	f.CreatedTo = parseFeedbackTime(q.Get("created_to"), true)

	appendUUID := func(list []pgtype.UUID, raw string) []pgtype.UUID {
		if id, err := util.ParseUUID(raw); err == nil {
			list = append(list, id)
		}
		return list
	}
	for _, raw := range splitCSV(q.Get("submitter_ids")) {
		if strings.EqualFold(raw, "me") {
			if viewerUserID != "" {
				f.SubmitterIDs = appendUUID(f.SubmitterIDs, viewerUserID)
			}
			continue
		}
		f.SubmitterIDs = appendUUID(f.SubmitterIDs, raw)
	}
	if rid := strings.TrimSpace(q.Get("reporter_user_id")); rid != "" {
		f.SubmitterIDs = appendUUID(f.SubmitterIDs, rid)
	}
	for _, raw := range splitCSV(q.Get("assignee_ids")) {
		switch {
		case strings.EqualFold(raw, "me"):
			if viewerUserID != "" {
				f.AssigneeIDs = appendUUID(f.AssigneeIDs, viewerUserID)
			}
		case strings.EqualFold(raw, "unassigned"), strings.EqualFold(raw, "none"):
			f.IncludeUnassigned = true
		default:
			f.AssigneeIDs = appendUUID(f.AssigneeIDs, raw)
		}
	}
	if hid := strings.TrimSpace(q.Get("handler_id")); hid != "" {
		f.AssigneeIDs = appendUUID(f.AssigneeIDs, hid)
	}
	f.StatusIn = splitCSV(q.Get("statuses"))
	f.LinkedIssueStatuses = splitCSV(q.Get("linked_issue_statuses"))
	if allowSource {
		if raw := strings.TrimSpace(q.Get("source_workspace_id")); raw != "" {
			if id, err := util.ParseUUID(raw); err == nil {
				f.SourceWorkspaceID = id
			}
		}
	}

	// A quick view or KPI bucket narrows the explicit status filter rather
	// than adding to it, so the two are intersected below.
	var viewStatuses []string
	view := strings.TrimSpace(q.Get("view"))
	switch view {
	case "mine_submitted":
		if viewerUserID != "" {
			f.SubmitterIDs = appendUUID(f.SubmitterIDs, viewerUserID)
		}
	case "pending_admin":
		// 「待受理」: every feedback still awaiting acceptance, whoever handles
		// it. Admins only — the summary only counts it for them, and the web
		// hides the option for everyone else.
		if !admin {
			return f, false
		}
		viewStatuses = append(viewStatuses, "pending")
	case "pending":
		// 「待我处理」: feedback whose current handler (当前处理人) is the
		// viewer — the same rule for admins and ordinary members alike.
		if viewerUserID != "" {
			f.AssigneeIDs = appendUUID(f.AssigneeIDs, viewerUserID)
		}
	case "needs_verify":
		viewStatuses = append(viewStatuses, "awaiting_verification")
		if viewerUserID != "" {
			f.SubmitterIDs = appendUUID(f.SubmitterIDs, viewerUserID)
		}
	case "closed":
		// Same set as the "Finished" KPI bucket (feedback_counts.closed): closed
		// and declined feedback.
		viewStatuses = append(viewStatuses, "closed", "declined")
	case "open":
		viewStatuses = append(viewStatuses, "accepted", "in_progress", "awaiting_verification")
	default:
		bucket := strings.TrimSpace(q.Get("bucket"))
		switch bucket {
		case "accepted":
			viewStatuses = append(viewStatuses, "accepted", "in_progress", "awaiting_verification")
		case "closed":
			viewStatuses = append(viewStatuses, "closed", "declined")
		}
	}
	if viewStatuses != nil {
		f.StatusIn = intersectFeedbackStatuses(f.StatusIn, viewStatuses)
	}
	if f.TypeKeys == nil {
		f.TypeKeys = []string{}
	}
	if f.SubmitterIDs == nil {
		f.SubmitterIDs = []pgtype.UUID{}
	}
	if f.AssigneeIDs == nil {
		f.AssigneeIDs = []pgtype.UUID{}
	}
	if f.StatusIn == nil {
		f.StatusIn = []string{}
	}
	if f.LinkedIssueStatuses == nil {
		f.LinkedIssueStatuses = []string{}
	}
	return f, true
}

// experienceFeedbackNoStatus matches no feedback status. It stands in for an
// empty intersection, since an empty status list means "any status".
const experienceFeedbackNoStatus = "__none__"

// intersectFeedbackStatuses keeps the view's statuses the caller also asked
// for. Without an explicit status filter the view's statuses apply as they
// are; an empty intersection matches nothing.
func intersectFeedbackStatuses(requested, view []string) []string {
	if len(requested) == 0 {
		return view
	}
	wanted := make(map[string]bool, len(requested))
	for _, s := range requested {
		wanted[s] = true
	}
	out := []string{}
	for _, s := range view {
		if wanted[s] {
			out = append(out, s)
		}
	}
	if len(out) == 0 {
		return []string{experienceFeedbackNoStatus}
	}
	return out
}

// experienceFeedbackSearchDirs reads the keyword search. `search_in` selects
// the columns the keyword matches: title (default, the web behaviour), body, or
// all. The web app never sends it; the CLI defaults to all when deduplicating.
func experienceFeedbackSearch(r *http.Request) (pgtype.Text, string) {
	raw := strings.TrimSpace(r.URL.Query().Get("q"))
	searchIn := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("search_in")))
	switch searchIn {
	case "title", "body", "all":
	default:
		searchIn = "title"
	}
	if raw == "" {
		return pgtype.Text{}, searchIn
	}
	// A query written as several words matches items that contain every word
	// in order, with anything (or nothing) between them. "共享智能体 运行时"
	// therefore finds "共享智能体运行时" instead of missing it, which matters
	// most for the CLI dedupe search before creating a new item.
	terms := splitSearchTerms(raw)
	if len(terms) == 0 {
		return pgtype.Text{}, searchIn
	}
	for i, term := range terms {
		terms[i] = escapeLike(term)
	}
	return pgtype.Text{String: "%" + strings.Join(terms, "%") + "%", Valid: true}, searchIn
}

// experienceFeedbackWebURL points at the feedback page, opening the item when
// the display id is known. It is relative when the deployment has no
// configured web origin so callers still get a usable path.
func experienceFeedbackWebURL(appURL, workspaceSlug, displayID string) string {
	if workspaceSlug == "" || displayID == "" {
		return ""
	}
	path := "/" + workspaceSlug + "/feedback?ref=" + url.QueryEscape(displayID)
	if appURL == "" {
		return path
	}
	return strings.TrimRight(appURL, "/") + path
}

// experienceFeedbackListSort reads the header-sort request. `sort` names the
// column (created_at by default) and `order` is asc/desc (desc by default);
// the legacy `sort=workflow` still maps to the workflow-status order.
func experienceFeedbackListSort(r *http.Request) (field string, dir string, workflow bool) {
	q := r.URL.Query()
	rawField := strings.ToLower(strings.TrimSpace(q.Get("sort")))
	rawDir := strings.ToLower(strings.TrimSpace(q.Get("order")))
	if rawDir != "asc" && rawDir != "desc" {
		rawDir = "desc"
	}
	switch rawField {
	case "", "workflow":
		if rawField == "workflow" {
			return "status", "asc", true
		}
		return "created_at", rawDir, false
	case "created_at", "updated_at", "title", "display_id", "type_key", "status":
		return rawField, rawDir, false
	default:
		return "created_at", rawDir, false
	}
}

// Resolve the workspace, links and actors once per page. A quiet open
// board should not need a database round trip per row on every refresh.
func (h *Handler) experienceFeedbackItems(r *http.Request, acc experienceFeedbackAccess, rows []db.ExperienceFeedback) []ExperienceFeedbackListItem {
	items := make([]ExperienceFeedbackListItem, 0, len(rows))
	if len(rows) == 0 {
		return items
	}
	wsID := rows[0].WorkspaceID
	ws, err := h.Queries.GetWorkspace(r.Context(), wsID)
	var prefix, slug string
	if err == nil {
		prefix = IssuePrefixForWorkspace(ws)
		slug = ws.Slug
	}
	// The link opens the feedback where the viewer can act on it: the hub for
	// hub members, otherwise the workspace the request came from.
	if !acc.seesHub() {
		if lws, err := h.Queries.GetWorkspace(r.Context(), acc.requestWS); err == nil {
			slug = lws.Slug
		}
	}
	sourceViews := map[pgtype.UUID]*ExperienceFeedbackSourceWorkspaceView{}
	sourceIDs := []pgtype.UUID{}
	seenSource := map[pgtype.UUID]bool{}
	for _, row := range rows {
		if !row.SourceWorkspaceID.Valid || row.SourceWorkspaceID == row.WorkspaceID || seenSource[row.SourceWorkspaceID] {
			continue
		}
		seenSource[row.SourceWorkspaceID] = true
		sourceIDs = append(sourceIDs, row.SourceWorkspaceID)
	}
	if len(sourceIDs) > 0 {
		if sources, err := h.Queries.ListWorkspaceNamesByIDs(r.Context(), sourceIDs); err == nil {
			for _, sws := range sources {
				sourceViews[sws.ID] = &ExperienceFeedbackSourceWorkspaceView{
					ID:   uuidToString(sws.ID),
					Name: sws.Name,
					Slug: sws.Slug,
				}
			}
		}
	}
	// A viewer outside the hub sees a linked task read-only when the task is
	// visible to them (no private project of the hub hides it). Hub members
	// open the task in the hub itself.
	links := h.feedbackLinks(r, rows, prefix, !acc.isHub)
	ids := db.ListFeedbackActorNamesParams{WorkspaceID: wsID}
	feedbackIDs := make([]pgtype.UUID, 0, len(rows))
	for _, row := range rows {
		ids.UserIds = append(ids.UserIds, row.ReporterUserID)
		feedbackIDs = append(feedbackIDs, row.ID)
		if row.HandlerID.Valid && row.HandlerType.String == "member" {
			ids.UserIds = append(ids.UserIds, row.HandlerID)
		}
	}
	commentCounts := map[pgtype.UUID]int{}
	if counts, err := h.Queries.CountExperienceFeedbackCommentsByFeedbackIDs(r.Context(), db.CountExperienceFeedbackCommentsByFeedbackIDsParams{
		WorkspaceID: wsID,
		FeedbackIds: feedbackIDs,
	}); err == nil {
		for _, count := range counts {
			commentCounts[count.FeedbackID] = int(count.CommentCount)
		}
	}
	type actorKey struct {
		kind string
		id   pgtype.UUID
	}
	names := map[actorKey]string{}
	actors, err := h.Queries.ListFeedbackActorNames(r.Context(), ids)
	if err == nil {
		for _, actor := range actors {
			names[actorKey{actor.ActorType, actor.ID}] = actor.Name
		}
	}
	statusSince := h.feedbackStatusSince(r, rows)
	for _, row := range rows {
		item := experienceFeedbackItem(row, links, acc)
		item.StatusChangedAt = statusSince[row.ID]
		item.CommentCount = commentCounts[row.ID]
		if slug != "" {
			item.URL = experienceFeedbackWebURL(h.cfg.AppURL, slug, item.DisplayID)
		}
		if view, ok := sourceViews[row.SourceWorkspaceID]; ok {
			v := *view
			item.SourceWorkspace = &v
		}
		item.Reporter.Name = names[actorKey{"member", row.ReporterUserID}]
		if item.Handler != nil {
			item.Handler.Name = names[actorKey{row.HandlerType.String, row.HandlerID}]
		}
		items = append(items, item)
	}
	return items
}

func experienceFeedbackItem(
	row db.ExperienceFeedback,
	links map[pgtype.UUID]ExperienceFeedbackLinkedIssueView,
	acc experienceFeedbackAccess,
) ExperienceFeedbackListItem {
	// The original type owns the number forever. Reclassification changes
	// the category shown to users without breaking existing references.
	currentType := row.TypeKey
	if row.TypeOverride.Valid {
		currentType = row.TypeOverride.String
	}
	item := ExperienceFeedbackListItem{
		ID:        uuidToString(row.ID),
		DisplayID: experienceFeedbackDisplayID(row.TypeKey, row.Number),
		TypeKey:   currentType,
		Title:     row.Title,
		SceneKey:  row.SceneKey,
		Status:    row.Status,
		CreatedAt: timestampToString(row.CreatedAt),
		UpdatedAt: timestampToString(row.UpdatedAt),
		Reporter: ExperienceFeedbackHandlerView{
			Type: "member",
			ID:   uuidToString(row.ReporterUserID),
		},
		Permissions: ExperienceFeedbackPermissions{},
		Transitions: []ExperienceFeedbackTransitionOption{},
	}
	if acc.canManage() {
		// Hub members collaborate on every feedback in the hub: anyone may
		// edit, delete, assign, hand over and move it through its workflow.
		item.Permissions.CanEdit = true
		item.Permissions.CanDelete = true
		item.Permissions.CanLink = true
		item.Transitions = experienceFeedbackAvailableTransitions(row.Status)
		if row.Status == "pending" {
			item.Permissions.CanAccept = true
		}
		item.Permissions.CanAssign = !row.LinkedIssueID.Valid
		if !row.LinkedIssueID.Valid && (row.Status == "accepted" || row.Status == "in_progress") {
			item.Permissions.CanHandover = true
		}
		if row.Status == "awaiting_verification" {
			item.Permissions.CanVerify = true
		}
	} else {
		// Outside the hub a member only owns what they reported: they may edit
		// or delete it and decide its verification, but never accept, assign,
		// move or hand it over.
		item.Permissions.CanEdit = acc.canEdit(row)
		item.Permissions.CanDelete = acc.canEdit(row)
		if row.Status == "awaiting_verification" && acc.canVerify(row) {
			item.Permissions.CanVerify = true
			item.Transitions = experienceFeedbackVerifyTransitions()
		}
	}
	_, primaryVisible := links[row.LinkedIssueID]
	// Outside the hub the header keeps hiding the assignee of a linked task;
	// the task itself is readable there now, but not its assignment.
	handlerVisible := !row.LinkedIssueID.Valid || (acc.seesHub() && primaryVisible)
	if row.HandlerType.String == "member" && row.HandlerID.Valid && handlerVisible {
		item.Handler = &ExperienceFeedbackHandlerView{
			Type: row.HandlerType.String,
			ID:   uuidToString(row.HandlerID),
		}
	}
	for _, id := range feedbackLinkIDs(row) {
		if view, ok := links[id]; ok {
			item.LinkedIssues = append(item.LinkedIssues, view)
			if id == row.LinkedIssueID {
				item.LinkedIssue = &view
			}
		}
	}
	return item
}

func (h *Handler) ListExperienceFeedback(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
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
	if title := strings.TrimSpace(r.URL.Query().Get("similar_title")); title != "" {
		h.similarFeedback(w, r, acc, title, r.URL.Query().Get("similar_scene"))
		return
	}
	admin := experienceFeedbackCanTriage(acc, member.Role)
	filters, ok := experienceFeedbackListFilters(r, viewerUserID, admin, acc.readsWholeHub())
	if !ok {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("linked_issue_id")); raw != "" {
		id, ok := parseUUIDOrBadRequest(w, raw, "linked_issue_id")
		if !ok {
			return
		}
		filters.LinkedIssueID = id
	}
	if !acc.readsWholeHub() {
		filters.VisibleWorkspaceID = wsUUID
		filters.VisibleUserID = parseUUID(viewerUserID)
	}
	// The query hides every private-project issue from viewers outside the
	// hub. A hub viewer must still not learn which feedback serves an issue
	// in a private project they cannot see, so an invisible or unknown issue
	// matches nothing.
	linkedIssueHidden := false
	if filters.LinkedIssueID.Valid && acc.seesHub() {
		hidden, err := h.hiddenProjects(r, uuidToString(acc.storageWS))
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list feedback")
			return
		}
		issues, err := h.Queries.ListFeedbackLinkedIssues(r.Context(), db.ListFeedbackLinkedIssuesParams{
			WorkspaceID: acc.storageWS,
			Ids:         []pgtype.UUID{filters.LinkedIssueID},
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list feedback")
			return
		}
		linkedIssueHidden = len(issues) == 0 || !hidden.CanSeeProject(issues[0].ProjectID)
	}
	page := queryIntDefault(r, "page", 1)
	pageSize := queryIntDefault(r, "page_size", 20)
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	// Cap rather than reset an oversized page so a caller asking for more
	// still gets the largest page, as the CLI help documents.
	if pageSize > experienceFeedbackMaxPageSize {
		pageSize = experienceFeedbackMaxPageSize
	}
	offset := (page - 1) * pageSize
	searchQuery, searchIn := experienceFeedbackSearch(r)
	sortField, sortDir, workflowSort := experienceFeedbackListSort(r)
	if linkedIssueHidden {
		writeJSON(w, http.StatusOK, map[string]any{
			"items":     []ExperienceFeedbackListItem{},
			"total":     0,
			"page":      page,
			"page_size": pageSize,
		})
		return
	}

	countParams := db.CountExperienceFeedbackParams{
		WorkspaceID:         acc.storageWS,
		TypeKey:             filters.TypeKey,
		SceneKey:            filters.SceneKey,
		TypeKeys:            filters.TypeKeys,
		SubmitterIds:        filters.SubmitterIDs,
		AssigneeIds:         filters.AssigneeIDs,
		IncludeUnassigned:   filters.IncludeUnassigned,
		StatusIn:            filters.StatusIn,
		LinkedIssueStatuses: filters.LinkedIssueStatuses,
		LinkedIssueID:       filters.LinkedIssueID,
		CreatedFrom:         filters.CreatedFrom,
		CreatedTo:           filters.CreatedTo,
		SourceWorkspaceID:   filters.SourceWorkspaceID,
		VisibleWorkspaceID:  filters.VisibleWorkspaceID,
		VisibleUserID:       filters.VisibleUserID,
		SearchQuery:         searchQuery,
		SearchIn:            searchIn,
	}
	total, err := h.Queries.CountExperienceFeedback(r.Context(), countParams)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to count feedback")
		return
	}
	var rows []db.ExperienceFeedback
	if workflowSort {
		rows, err = h.Queries.ListExperienceFeedbackWorkflowOrder(r.Context(), db.ListExperienceFeedbackWorkflowOrderParams{
			WorkspaceID:         acc.storageWS,
			TypeKey:             filters.TypeKey,
			SceneKey:            filters.SceneKey,
			TypeKeys:            filters.TypeKeys,
			SubmitterIds:        filters.SubmitterIDs,
			AssigneeIds:         filters.AssigneeIDs,
			IncludeUnassigned:   filters.IncludeUnassigned,
			StatusIn:            filters.StatusIn,
			LinkedIssueStatuses: filters.LinkedIssueStatuses,
			LinkedIssueID:       filters.LinkedIssueID,
			CreatedFrom:         filters.CreatedFrom,
			CreatedTo:           filters.CreatedTo,
			SourceWorkspaceID:   filters.SourceWorkspaceID,
			VisibleWorkspaceID:  filters.VisibleWorkspaceID,
			VisibleUserID:       filters.VisibleUserID,
			SearchQuery:         searchQuery,
			SearchIn:            searchIn,
			PageLimit:           int32(pageSize),
			PageOffset:          int32(offset),
		})
	} else {
		rows, err = h.Queries.ListExperienceFeedback(r.Context(), db.ListExperienceFeedbackParams{
			WorkspaceID:         acc.storageWS,
			TypeKey:             filters.TypeKey,
			SceneKey:            filters.SceneKey,
			TypeKeys:            filters.TypeKeys,
			SubmitterIds:        filters.SubmitterIDs,
			AssigneeIds:         filters.AssigneeIDs,
			IncludeUnassigned:   filters.IncludeUnassigned,
			StatusIn:            filters.StatusIn,
			LinkedIssueStatuses: filters.LinkedIssueStatuses,
			LinkedIssueID:       filters.LinkedIssueID,
			CreatedFrom:         filters.CreatedFrom,
			CreatedTo:           filters.CreatedTo,
			SourceWorkspaceID:   filters.SourceWorkspaceID,
			VisibleWorkspaceID:  filters.VisibleWorkspaceID,
			VisibleUserID:       filters.VisibleUserID,
			SearchQuery:         searchQuery,
			SearchIn:            searchIn,
			SortField:           sortField,
			SortDir:             sortDir,
			PageLimit:           int32(pageSize),
			PageOffset:          int32(offset),
		})
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list feedback")
		return
	}

	items := h.experienceFeedbackItems(r, acc, rows)
	writeJSON(w, http.StatusOK, map[string]any{
		"items":     items,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	})
}

// ExperienceFeedbackReporterView is one choice of the submitter filter.
type ExperienceFeedbackReporterView struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ListExperienceFeedbackReporters lists who reported the feedback the viewer
// can see. Hub feedback comes from source workspaces whose reporters are
// usually not members of the hub, so the workspace member list cannot name
// them in the submitter filter.
func (h *Handler) ListExperienceFeedbackReporters(w http.ResponseWriter, r *http.Request) {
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
	params := db.ListExperienceFeedbackReportersParams{WorkspaceID: acc.storageWS}
	if !acc.readsWholeHub() {
		params.VisibleWorkspaceID = wsUUID
		params.VisibleUserID = parseUUID(viewerUserID)
	}
	rows, err := h.Queries.ListExperienceFeedbackReporters(r.Context(), params)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list reporters")
		return
	}
	items := make([]ExperienceFeedbackReporterView, 0, len(rows))
	for _, row := range rows {
		items = append(items, ExperienceFeedbackReporterView{ID: uuidToString(row.ID), Name: row.Name})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) GetExperienceFeedbackSummary(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}
	userID := parseUUID(uuidToString(member.UserID))
	viewerID := uuidToString(member.UserID)
	acc, ok := h.requireExperienceFeedbackAccess(w, r, wsUUID, viewerID)
	if !ok {
		return
	}

	// Counts always cover what the viewer may see: the whole hub for hub
	// members, their visible slice for everyone else.
	var visibleWorkspaceID, visibleUserID pgtype.UUID
	if !acc.readsWholeHub() {
		visibleWorkspaceID = wsUUID
		visibleUserID = userID
	}
	count := func(statusIn []string) (int64, error) {
		return h.Queries.CountExperienceFeedback(r.Context(), db.CountExperienceFeedbackParams{
			WorkspaceID:         acc.storageWS,
			TypeKeys:            []string{},
			SubmitterIds:        []pgtype.UUID{},
			AssigneeIds:         []pgtype.UUID{},
			StatusIn:            statusIn,
			LinkedIssueStatuses: []string{},
			VisibleWorkspaceID:  visibleWorkspaceID,
			VisibleUserID:       visibleUserID,
		})
	}
	all, err := count([]string{})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	accepted, err := count([]string{"accepted", "in_progress", "awaiting_verification"})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	closed, err := count([]string{"closed", "declined"})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	var pendingAdmin int64
	admin := experienceFeedbackCanTriage(acc, member.Role)
	if admin {
		pendingAdmin, err = h.Queries.CountExperienceFeedbackByStatus(r.Context(), db.CountExperienceFeedbackByStatusParams{
			WorkspaceID: acc.storageWS,
			Status:      "pending",
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
			return
		}
	}
	needsVerify, err := h.Queries.CountExperienceFeedbackNeedsVerifyForReporter(r.Context(), db.CountExperienceFeedbackNeedsVerifyForReporterParams{
		WorkspaceID:    acc.storageWS,
		ReporterUserID: userID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
		return
	}
	sources := []ExperienceFeedbackSourceView{}
	if acc.readsWholeHub() && acc.hubEnabled {
		rows, err := h.Queries.ListExperienceFeedbackSources(r.Context(), acc.storageWS)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to summarize feedback")
			return
		}
		for _, row := range rows {
			sources = append(sources, ExperienceFeedbackSourceView{
				WorkspaceID: uuidToString(row.WorkspaceID),
				Name:        row.Name,
				Slug:        row.Slug,
				Count:       row.Count,
			})
		}
	}

	writeJSON(w, http.StatusOK, ExperienceFeedbackSummaryResponse{
		All:              all,
		AcceptedBucket:   accepted,
		ClosedBucket:     closed,
		PendingForAdmin:  pendingAdmin,
		NeedsVerifyMine:  needsVerify,
		Sources:          sources,
		CanManage:        admin,
		HubWorkspaceSlug: hubSlugForVisitor(acc),
		PollChanges:      acc.hubEnabled && !acc.isHub,
	})
}

type CreateExperienceFeedbackRequest struct {
	TypeKey       string   `json:"type_key"`
	Title         string   `json:"title"`
	Body          string   `json:"body"`
	SceneKey      string   `json:"scene_key"`
	AttachmentIDs []string `json:"attachment_ids"`
}

func validExperienceFeedbackTypeKey(key string) bool {
	_, ok := experienceFeedbackTypePrefix[key]
	return ok
}

// ExperienceFeedbackCreateResponse returns the feedback in the same shape as
// the detail endpoint, plus whether this response replayed an earlier create
// (same Idempotency-Key) and the key it was attributed to.
type ExperienceFeedbackCreateResponse struct {
	ExperienceFeedbackDetailResponse
	Replayed       bool   `json:"replayed"`
	IdempotencyKey string `json:"idempotency_key,omitempty"`
}

func (h *Handler) CreateExperienceFeedbackItem(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	_, ok = h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}
	viewerUserID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	actor, ok := h.resolveFeedbackActor(w, r, workspaceID)
	if !ok {
		return
	}
	// Feedback is stored in the hub workspace; source_workspace_id keeps the
	// workspace the reporter submitted from. Idempotency keys and attachments
	// stay scoped to the request workspace.
	acc, ok := h.requireExperienceFeedbackAccess(w, r, wsUUID, viewerUserID)
	if !ok {
		return
	}

	var req CreateExperienceFeedbackRequest
	if !decodeExperienceFeedbackBody(w, r, experienceFeedbackContentBodyLimit, &req) {
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Body = strings.TrimSpace(req.Body)
	req.SceneKey = strings.TrimSpace(req.SceneKey)
	if !validExperienceFeedbackTypeKey(req.TypeKey) || !validExperienceFeedbackFields(req.Title, req.Body, req.SceneKey) {
		writeError(w, http.StatusBadRequest, "invalid feedback fields")
		return
	}
	if len(req.AttachmentIDs) > experienceFeedbackMaxCreateAttachments {
		writeError(w, http.StatusBadRequest, "too many attachment_ids")
		return
	}
	attachmentIDs := make([]pgtype.UUID, 0, len(req.AttachmentIDs))
	for _, raw := range req.AttachmentIDs {
		id, ok := parseAttachmentID(raw)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid attachment_ids")
			return
		}
		attachmentIDs = append(attachmentIDs, id)
	}

	idempotencyKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	requestHash := experienceFeedbackRequestHash(req, actor)

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	if idempotencyKey != "" {
		if len(idempotencyKey) > 200 {
			writeError(w, http.StatusBadRequest, "invalid Idempotency-Key")
			return
		}
		if _, err := qtx.CreateExperienceFeedbackIdempotency(r.Context(), db.CreateExperienceFeedbackIdempotencyParams{
			WorkspaceID:    wsUUID,
			IdempotencyKey: idempotencyKey,
			RequestHash:    requestHash,
		}); err != nil {
			if !errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return
			}
			// The key was already used: replay the original feedback for the
			// same request, refuse a different one.
			existing, err := qtx.GetExperienceFeedbackIdempotency(r.Context(), db.GetExperienceFeedbackIdempotencyParams{
				WorkspaceID:    wsUUID,
				IdempotencyKey: idempotencyKey,
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return
			}
			if existing.RequestHash != requestHash {
				writeError(w, http.StatusConflict, "idempotency key already used with a different request")
				return
			}
			if !existing.FeedbackID.Valid {
				writeError(w, http.StatusConflict, "request with this idempotency key is still in progress")
				return
			}
			row, err := qtx.GetExperienceFeedbackByID(r.Context(), db.GetExperienceFeedbackByIDParams{
				WorkspaceID: acc.storageWS,
				ID:          existing.FeedbackID,
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return
			}
			// The hash already binds the key to this actor; never replay a
			// feedback the caller could not otherwise see.
			if !acc.canSee(row) {
				writeError(w, http.StatusConflict, "idempotency key already used with a different request")
				return
			}
			duplicateURLs, ok := h.reconcileReplayAttachments(w, r, qtx, wsUUID, row.ID, attachmentIDs, actor)
			if !ok {
				return
			}
			if err := tx.Commit(r.Context()); err != nil {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return
			}
			// Only drop the stored objects once the rows are really gone.
			h.deleteS3Objects(r.Context(), duplicateURLs)
			detail, ok := h.experienceFeedbackDetailResponse(w, r, acc, row)
			if !ok {
				return
			}
			writeJSON(w, http.StatusOK, ExperienceFeedbackCreateResponse{
				ExperienceFeedbackDetailResponse: detail,
				Replayed:                         true,
				IdempotencyKey:                   idempotencyKey,
			})
			return
		}
	}

	num, err := qtx.IncrementExperienceFeedbackCounter(r.Context(), db.IncrementExperienceFeedbackCounterParams{
		WorkspaceID: acc.storageWS,
		TypeKey:     req.TypeKey,
	})
	if err != nil {
		slog.Warn("increment experience feedback counter failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	created, err := qtx.CreateExperienceFeedback(r.Context(), db.CreateExperienceFeedbackParams{
		WorkspaceID:       acc.storageWS,
		TypeKey:           req.TypeKey,
		Number:            num,
		Title:             req.Title,
		Body:              req.Body,
		SceneKey:          req.SceneKey,
		ReporterUserID:    parseUUID(actor.ReporterID),
		SubmittedByType:   pgtype.Text{String: actor.Type, Valid: true},
		SubmittedByID:     parseUUID(actor.ID),
		SourceWorkspaceID: wsUUID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	for _, attachmentID := range attachmentIDs {
		if _, err := qtx.BindAttachmentToFeedback(r.Context(), db.BindAttachmentToFeedbackParams{
			UploaderType: actor.Type, UploaderID: parseUUID(actor.ID),
			ID:          attachmentID,
			WorkspaceID: wsUUID,
			FeedbackID:  created.ID,
		}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusBadRequest, "attachment not found")
				return
			}
			writeError(w, http.StatusInternalServerError, "failed to create feedback")
			return
		}
	}
	createdPayload, _ := json.Marshal(map[string]any{
		"action":    "created",
		"status":    "pending",
		"title":     created.Title,
		"type_key":  created.TypeKey,
		"scene_key": created.SceneKey,
	})
	if _, err := qtx.CreateExperienceFeedbackEvent(r.Context(), db.CreateExperienceFeedbackEventParams{
		WorkspaceID: acc.storageWS,
		FeedbackID:  created.ID,
		Kind:        "system",
		ActorType:   actor.Type,
		ActorID:     parseUUID(actor.ID),
		ToStatus:    pgtype.Text{String: "pending", Valid: true},
		Payload:     createdPayload,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}
	if idempotencyKey != "" {
		if err := qtx.SetExperienceFeedbackIdempotencyFeedback(r.Context(), db.SetExperienceFeedbackIdempotencyFeedbackParams{
			WorkspaceID:    wsUUID,
			IdempotencyKey: idempotencyKey,
			FeedbackID:     created.ID,
		}); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create feedback")
			return
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return
	}

	h.publishExperienceFeedbackChange(workspaceID, acc.storageWS, created.SourceWorkspaceID)
	detail, ok := h.experienceFeedbackDetailResponse(w, r, acc, created)
	if !ok {
		return
	}
	writeJSON(w, http.StatusCreated, ExperienceFeedbackCreateResponse{
		ExperienceFeedbackDetailResponse: detail,
		IdempotencyKey:                   idempotencyKey,
	})
}

func queryIntDefault(r *http.Request, key string, def int) int {
	v := strings.TrimSpace(r.URL.Query().Get(key))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return def
	}
	return n
}

// feedbackAttachmentHasOtherBinding reports whether an attachment already
// belongs to another record (issue, comment, chat, task or captured source
// context). Such a row must never be treated as a retry duplicate.
func feedbackAttachmentHasOtherBinding(a db.Attachment) bool {
	return a.IssueID.Valid || a.CommentID.Valid || a.ChatSessionID.Valid ||
		a.ChatMessageID.Valid || a.TaskID.Valid || a.SourceContextID.Valid
}

// feedbackActorOwnsAttachment reports whether the acting member or agent
// uploaded this attachment. Cleanup only ever removes the retry's own upload.
func feedbackActorOwnsAttachment(a db.Attachment, actor feedbackActor) bool {
	return a.UploaderType == actor.Type && uuidToString(a.UploaderID) == actor.ID
}

// reconcileReplayAttachments handles attachment_ids sent with an idempotent
// replay. The original create already committed its attachments, so files the
// retry uploaded again are duplicates: delete the unbound copy instead of
// leaving it behind. A file the feedback is still missing (the first attempt
// failed before binding it) is bound now so the retry converges.
//
// It returns the storage URLs of rows deleted as duplicates so the caller can
// remove their objects after the transaction commits, and whether the replay
// may proceed. Deletion is limited to uploads by this same actor that carry no
// other business binding.
func (h *Handler) reconcileReplayAttachments(
	w http.ResponseWriter,
	r *http.Request,
	qtx *db.Queries,
	wsUUID pgtype.UUID,
	feedbackID pgtype.UUID,
	attachmentIDs []pgtype.UUID,
	actor feedbackActor,
) ([]string, bool) {
	if len(attachmentIDs) == 0 {
		return nil, true
	}
	existing, err := qtx.ListFeedbackAttachments(r.Context(), feedbackID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create feedback")
		return nil, false
	}
	attachedNames := make(map[string]int, len(existing))
	for _, a := range existing {
		attachedNames[a.Filename]++
	}
	deletedURLs := make([]string, 0)
	for _, attachmentID := range attachmentIDs {
		att, err := qtx.LockAttachmentRow(r.Context(), db.LockAttachmentRowParams{
			ID:          attachmentID,
			WorkspaceID: wsUUID,
		})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusBadRequest, "attachment not found")
				return nil, false
			}
			writeError(w, http.StatusInternalServerError, "failed to create feedback")
			return nil, false
		}
		if att.FeedbackID == feedbackID {
			if attachedNames[att.Filename] > 0 {
				attachedNames[att.Filename]--
			}
			continue
		}
		if att.FeedbackID.Valid {
			writeError(w, http.StatusBadRequest, "attachment not found")
			return nil, false
		}
		if feedbackAttachmentHasOtherBinding(att) {
			writeError(w, http.StatusBadRequest, "attachment not found")
			return nil, false
		}
		if attachedNames[att.Filename] > 0 {
			attachedNames[att.Filename]--
			if !feedbackActorOwnsAttachment(att, actor) {
				writeError(w, http.StatusBadRequest, "attachment not found")
				return nil, false
			}
			deleted, err := qtx.DeleteAttachment(r.Context(), db.DeleteAttachmentParams{
				ID:          att.ID,
				WorkspaceID: wsUUID,
			})
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusInternalServerError, "failed to create feedback")
				return nil, false
			}
			if err == nil && deleted.Changed {
				deletedURLs = append(deletedURLs, att.Url)
			}
			continue
		}
		if _, err := qtx.BindAttachmentToFeedback(r.Context(), db.BindAttachmentToFeedbackParams{
			UploaderType: actor.Type, UploaderID: parseUUID(actor.ID),
			ID:          att.ID,
			WorkspaceID: wsUUID,
			FeedbackID:  feedbackID,
		}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusBadRequest, "attachment not found")
				return nil, false
			}
			writeError(w, http.StatusInternalServerError, "failed to create feedback")
			return nil, false
		}
	}
	return deletedURLs, true
}

// Send an invalidation only. Each viewer reloads the links they may access.
func (h *Handler) publishFeedbackChange(workspaceID string) {
	h.publish(protocol.EventFeedbackChanged, workspaceID, "system", "", map[string]any{})
}
