package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/feedbackattachment"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type ExperienceFeedbackDetailResponse struct {
	ExperienceFeedbackListItem
	Body         string                             `json:"body"`
	Events       []ExperienceFeedbackEventView      `json:"events"`
	SubmittedBy  *ExperienceFeedbackHandlerView     `json:"submitted_by,omitempty"`
	Attachments  []ExperienceFeedbackAttachmentView `json:"attachments"`
	SourceIssues []FeedbackSourceIssueView          `json:"source_issues,omitempty"`
}

type ExperienceFeedbackAttachmentView struct {
	CanRemove   bool   `json:"can_remove"`
	ID          string `json:"id"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	SizeBytes   int64  `json:"size_bytes"`
	URL         string `json:"url,omitempty"`
	CreatedAt   string `json:"created_at"`
}

type ExperienceFeedbackEventView struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	ActorType  string `json:"actor_type"`
	ActorID    string `json:"actor_id"`
	ActorName  string `json:"actor_name,omitempty"`
	FromStatus string `json:"from_status,omitempty"`
	ToStatus   string `json:"to_status,omitempty"`
	// Action names what the actor did (set_handler, link_issue, updated,
	// attachment_added, attachment_removed, ...), so the timeline can describe events that do not
	// change the status.
	Action        string                               `json:"action,omitempty"`
	HandlerChange *ExperienceFeedbackHandlerChangeView `json:"handler_change,omitempty"`
	Changes       []ExperienceFeedbackEventChangeView  `json:"changes,omitempty"`
	FromIssue     *ExperienceFeedbackEventIssueView    `json:"from_issue,omitempty"`
	ToIssue       *ExperienceFeedbackEventIssueView    `json:"to_issue,omitempty"`
	// The issue states are "none", "unavailable" or "visible"; the issue is
	// set only for "visible". An absent state means the event recorded nothing.
	FromIssueState string                                 `json:"from_issue_state,omitempty"`
	ToIssueState   string                                 `json:"to_issue_state,omitempty"`
	Attachment     *ExperienceFeedbackEventAttachmentView `json:"attachment,omitempty"`
	Initial        *ExperienceFeedbackEventInitialView    `json:"initial,omitempty"`
	CreatedAt      string                                 `json:"created_at"`
}

// ExperienceFeedbackHandlerChangeView carries the handler before and after an
// assignment. A nil From means "unassigned" (the change is known); the whole
// HandlerChange is nil when the event did not record a handler change.
type ExperienceFeedbackHandlerChangeView struct {
	From *ExperienceFeedbackHandlerView `json:"from"`
	To   *ExperienceFeedbackHandlerView `json:"to"`
}

type ExperienceFeedbackEventChangeView struct {
	Field string `json:"field"`
	From  string `json:"from"`
	To    string `json:"to"`
}

type ExperienceFeedbackEventIssueView struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier,omitempty"`
}

type ExperienceFeedbackEventAttachmentView struct {
	ID       string `json:"id"`
	Filename string `json:"filename"`
}

type ExperienceFeedbackEventInitialView struct {
	Status   string                         `json:"status,omitempty"`
	Handler  *ExperienceFeedbackHandlerView `json:"handler"`
	Title    string                         `json:"title,omitempty"`
	TypeKey  string                         `json:"type_key,omitempty"`
	SceneKey string                         `json:"scene_key,omitempty"`
}

// feedbackEventPayload is the subset of experience_feedback_event.payload the
// detail response reads. Pointer fields distinguish "recorded as unassigned"
// from "older event did not record it".
type feedbackEventPayload struct {
	Action          string                              `json:"action"`
	IssueID         string                              `json:"issue_id"`
	FromIssueID     *string                             `json:"from_issue_id"`
	HandlerSource   string                              `json:"handler_source"`
	HandlerType     string                              `json:"handler_type"`
	HandlerID       string                              `json:"handler_id"`
	FromHandlerType *string                             `json:"from_handler_type"`
	FromHandlerID   *string                             `json:"from_handler_id"`
	Changes         []ExperienceFeedbackEventChangeView `json:"changes"`
	AttachmentID    string                              `json:"attachment_id"`
	Filename        string                              `json:"filename"`
	Status          string                              `json:"status"`
	Title           string                              `json:"title"`
	TypeKey         string                              `json:"type_key"`
	SceneKey        string                              `json:"scene_key"`
	SourceIDs       []pgtype.UUID                       `json:"source_issue_ids"`
	// handlerRedacted is set when a recorded handler change was removed for a
	// viewer outside the hub; it is never stored.
	handlerRedacted bool
}

func feedbackEventHandlerRefs(p feedbackEventPayload) []feedbackActorRef {
	var refs []feedbackActorRef
	add := func(kind, id string) {
		if kind == "" || id == "" {
			return
		}
		if _, err := util.ParseUUID(id); err != nil {
			return
		}
		refs = append(refs, feedbackActorRef{kind, parseUUID(id)})
	}
	add(p.HandlerType, p.HandlerID)
	if p.FromHandlerType != nil && p.FromHandlerID != nil {
		add(*p.FromHandlerType, *p.FromHandlerID)
	}
	return refs
}

func stringValue(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

type ExperienceFeedbackCommentView struct {
	ID         string `json:"id"`
	AuthorType string `json:"author_type"`
	AuthorID   string `json:"author_id"`
	AuthorName string `json:"author_name,omitempty"`
	Content    string `json:"content"`
	CreatedAt  string `json:"created_at"`
	// Attachments are the images posted with the comment; omitted for a plain
	// text comment so its shape stays unchanged.
	Attachments []AttachmentResponse `json:"attachments,omitempty"`
}

type ExperienceFeedbackTypeView struct {
	TypeKey  string `json:"type_key"`
	Label    string `json:"label"`
	IDPrefix string `json:"id_prefix"`
}

type ExperienceFeedbackSceneView struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Group string `json:"group"`
}

// experienceFeedbackScenes mirrors the scene keys the web feedback dialog
// offers (packages/views/experience-feedback/feedback-scene-catalog.ts) so a
// CLI caller can pick a valid scene_key. Labels and groups are the zh-CN names
// the dialog shows; the Boards groups follow the Boards panel sections. Keys
// never change: stored feedback rows refer to them.
var experienceFeedbackScenes = []ExperienceFeedbackSceneView{
	{Key: "work.inbox", Label: "收件箱", Group: "工作"},
	{Key: "work.my_issues", Label: "我的任务", Group: "工作"},
	{Key: "work.views", Label: "视图", Group: "工作"},
	{Key: "work.projects", Label: "项目", Group: "工作"},
	{Key: "boards.overview", Label: "工作区总览", Group: "看板 · 概览"},
	{Key: "boards.collab.workbench", Label: "个人工作台", Group: "看板 · 概览"},
	{Key: "boards.collab.delivery", Label: "项目交付", Group: "看板 · 交付"},
	{Key: "boards.collab.task", Label: "交付效率", Group: "看板 · 交付"},
	{Key: "boards.overview.missions", Label: "任务拆解", Group: "看板 · 交付"},
	{Key: "boards.overview.workload", Label: "工作量", Group: "看板 · 交付"},
	{Key: "boards.overview.agents", Label: "智能体协作", Group: "看板 · 协作"},
	{Key: "boards.overview.squads", Label: "小队动态", Group: "看板 · 协作"},
	{Key: "boards.overview.tasks", Label: "任务时间线", Group: "看板 · 协作"},
	{Key: "boards.collab.pipeline", Label: "代码流水线", Group: "看板 · 研发与运维"},
	{Key: "repositories.hub", Label: "代码活动", Group: "看板 · 研发与运维"},
	{Key: "boards.collab.ops", Label: "运维看板", Group: "看板 · 研发与运维"},
	{Key: "servers.hub", Label: "服务器", Group: "看板 · 研发与运维"},
	{Key: "boards.overview.usage", Label: "用量与成本", Group: "看板 · 用量"},
	{Key: "team.agents", Label: "智能体", Group: "团队"},
	{Key: "team.squads", Label: "小队", Group: "团队"},
	{Key: "team.skills", Label: "Skills", Group: "团队"},
	{Key: "team.runtimes", Label: "运行时", Group: "团队"},
	{Key: "team.usage", Label: "统计", Group: "团队"},
	{Key: "docs.hub", Label: "知识库", Group: "体验反馈与其它"},
	{Key: "chat.hub", Label: "聊天", Group: "体验反馈与其它"},
	{Key: "autopilots.hub", Label: "自动化", Group: "体验反馈与其它"},
	{Key: "settings.hub", Label: "设置", Group: "体验反馈与其它"},
	{Key: "feedback.hub", Label: "体验反馈", Group: "体验反馈与其它"},
}

type ExperienceFeedbackTransitionRequest struct {
	Action      string `json:"action"`
	ToStatus    string `json:"to_status"`
	Note        string `json:"note"`
	HandlerType string `json:"handler_type"`
	HandlerID   string `json:"handler_id"`
	IssueID     string `json:"issue_id"`
}

func (h *Handler) fillExperienceFeedbackActorName(r *http.Request, actorType string, actorID pgtype.UUID) string {
	if !actorID.Valid {
		return ""
	}
	switch actorType {
	case "member":
		if user, err := h.Queries.GetUser(r.Context(), actorID); err == nil {
			return user.Name
		}
	case "agent":
		if agent, err := h.Queries.GetAgent(r.Context(), actorID); err == nil {
			return agent.Name
		}
	}
	return ""
}

type feedbackActorRef struct {
	kind string
	id   pgtype.UUID
}

// feedbackActorNames resolves the names of many timeline or comment actors in
// one query. Missing actors and lookup errors leave the name empty, the same
// as fillExperienceFeedbackActorName.
func (h *Handler) feedbackActorNames(r *http.Request, refs []feedbackActorRef) map[feedbackActorRef]string {
	names := map[feedbackActorRef]string{}
	params := db.ListFeedbackActorNamesByIDsParams{UserIds: []pgtype.UUID{}, AgentIds: []pgtype.UUID{}, SquadIds: []pgtype.UUID{}}
	seen := map[feedbackActorRef]bool{}
	for _, ref := range refs {
		if !ref.id.Valid || seen[ref] {
			continue
		}
		seen[ref] = true
		switch ref.kind {
		case "member":
			params.UserIds = append(params.UserIds, ref.id)
		case "agent":
			params.AgentIds = append(params.AgentIds, ref.id)
		case "squad":
			params.SquadIds = append(params.SquadIds, ref.id)
		}
	}
	if len(params.UserIds) == 0 && len(params.AgentIds) == 0 && len(params.SquadIds) == 0 {
		return names
	}
	rows, err := h.Queries.ListFeedbackActorNamesByIDs(r.Context(), params)
	if err != nil {
		return names
	}
	for _, row := range rows {
		names[feedbackActorRef{row.ActorType, row.ID}] = row.Name
	}
	return names
}

func (h *Handler) GetExperienceFeedbackDetail(w http.ResponseWriter, r *http.Request) {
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
	detail, ok := h.experienceFeedbackDetailResponse(w, r, acc, row)
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, detail)
}

// experienceFeedbackDetailResponse builds the detail view: the list item plus
// body, event timeline, who submitted it and its attachments.
func (h *Handler) experienceFeedbackDetailResponse(w http.ResponseWriter, r *http.Request, acc experienceFeedbackAccess, row db.ExperienceFeedback) (ExperienceFeedbackDetailResponse, bool) {
	wsUUID := row.WorkspaceID
	item := h.experienceFeedbackItems(r, acc, []db.ExperienceFeedback{row})[0]

	events, err := h.Queries.ListExperienceFeedbackEvents(r.Context(), db.ListExperienceFeedbackEventsParams{
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load feedback")
		return ExperienceFeedbackDetailResponse{}, false
	}
	attachments, err := h.Queries.ListFeedbackAttachments(r.Context(), row.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load feedback")
		return ExperienceFeedbackDetailResponse{}, false
	}
	attachmentNames := make(map[string]string, len(attachments))
	for _, a := range attachments {
		attachmentNames[uuidToString(a.ID)] = a.Filename
	}

	payloads := make([]feedbackEventPayload, len(events))
	refs := make([]feedbackActorRef, 0, len(events)+1)
	for i, ev := range events {
		refs = append(refs, feedbackActorRef{ev.ActorType, ev.ActorID})
		var payload feedbackEventPayload
		if len(ev.Payload) > 0 && json.Unmarshal(ev.Payload, &payload) != nil {
			payload.Action = ""
		}
		payload = redactFeedbackEventHandler(acc, payload)
		payloads[i] = payload
		// The removal of a file still names it for an older "added" entry.
		if payload.AttachmentID != "" && payload.Filename != "" {
			attachmentNames[payload.AttachmentID] = payload.Filename
		}
		refs = append(refs, feedbackEventHandlerRefs(payload)...)
	}
	if row.SubmittedByType.Valid {
		refs = append(refs, feedbackActorRef{row.SubmittedByType.String, row.SubmittedByID})
	}
	names := h.feedbackActorNames(r, refs)

	handlerView := func(kind, id string) *ExperienceFeedbackHandlerView {
		if kind == "" || id == "" {
			return nil
		}
		if _, err := util.ParseUUID(id); err != nil {
			return nil
		}
		return &ExperienceFeedbackHandlerView{
			Type: kind,
			ID:   id,
			Name: names[feedbackActorRef{kind, parseUUID(id)}],
		}
	}

	// Tasks referenced by link events, resolved only when still visible to
	// the viewer. Viewers outside the hub see a linked task read-only; a task
	// in a private project of the hub stays unavailable. Newer events store
	// the issue UUID; older rows stored an identifier like VTX-12.
	issueRefs := map[string]ExperienceFeedbackEventIssueView{}
	rawIDs := map[string]bool{}
	for _, payload := range payloads {
		for _, id := range []string{payload.IssueID, stringValue(payload.FromIssueID)} {
			if id != "" {
				rawIDs[id] = true
			}
		}
	}
	if len(rawIDs) > 0 {
		if ws, err := h.Queries.GetWorkspace(r.Context(), wsUUID); err == nil {
			if prefix := IssuePrefixForWorkspace(ws); prefix != "" {
				hidden, err := h.hiddenProjects(r, uuidToString(wsUUID))
				if err == nil {
					byUUID := map[string]ExperienceFeedbackEventIssueView{}
					var ids []pgtype.UUID
					for raw := range rawIDs {
						if _, err := util.ParseUUID(raw); err == nil {
							ids = append(ids, parseUUID(raw))
							continue
						}
						issue, found, err := h.resolveIssueByIdentifierWithDescription(r.Context(), raw, uuidToString(wsUUID), false)
						if err != nil || !found || !hidden.CanSeeProject(issue.ProjectID) {
							continue
						}
						key := uuidToString(issue.ID)
						view := ExperienceFeedbackEventIssueView{
							ID:         key,
							Identifier: prefix + "-" + strconv.Itoa(int(issue.Number)),
						}
						byUUID[key] = view
						issueRefs[raw] = view
					}
					for uid, issue := range h.visibleFeedbackIssues(r, wsUUID, ids) {
						key := uuidToString(uid)
						byUUID[key] = ExperienceFeedbackEventIssueView{
							ID:         key,
							Identifier: prefix + "-" + strconv.Itoa(int(issue.Number)),
						}
					}
					for raw := range rawIDs {
						if _, ok := issueRefs[raw]; ok {
							continue
						}
						parsed, err := util.ParseUUID(raw)
						if err != nil {
							continue
						}
						if view, ok := byUUID[uuidToString(parsed)]; ok {
							issueRefs[raw] = view
						}
					}
				}
			}
		}
	}

	eventViews := make([]ExperienceFeedbackEventView, 0, len(events))
	var sourceIDs []pgtype.UUID
	// Handler state carried through older events, which only stored the new
	// handler: derive their "before" value from the previous assignment.
	trackedHandlerType, trackedHandlerID := "", ""
	for i, ev := range events {
		payload := redactHiddenTaskHandler(payloads[i], issueRefs)
		if ev.ActorType == "system" && ev.Kind == "system" && payload.Action == "archive_source_issues" {
			// Keep this migration record out of the public timeline.
			sourceIDs = append(sourceIDs, payload.SourceIDs...)
			continue
		}
		if payload.emptyAfterRedaction(ev) {
			continue
		}
		view := ExperienceFeedbackEventView{
			ID:        uuidToString(ev.ID),
			Kind:      ev.Kind,
			ActorType: ev.ActorType,
			ActorID:   uuidToString(ev.ActorID),
			Action:    payload.Action,
			CreatedAt: timestampToString(ev.CreatedAt),
		}
		view.ActorName = names[feedbackActorRef{ev.ActorType, ev.ActorID}]
		if ev.FromStatus.Valid {
			view.FromStatus = ev.FromStatus.String
		}
		if ev.ToStatus.Valid {
			view.ToStatus = ev.ToStatus.String
		}
		if payload.Action == "created" {
			status := payload.Status
			if status == "" {
				status = view.ToStatus
			}
			if status == "" {
				status = "pending"
			}
			view.Initial = &ExperienceFeedbackEventInitialView{
				Status:   status,
				Handler:  handlerView(trackedHandlerType, trackedHandlerID),
				Title:    payload.Title,
				TypeKey:  payload.TypeKey,
				SceneKey: payload.SceneKey,
			}
			trackedHandlerType, trackedHandlerID = payload.HandlerType, payload.HandlerID
		} else if payload.FromHandlerType != nil || payload.FromHandlerID != nil {
			view.HandlerChange = &ExperienceFeedbackHandlerChangeView{
				From: handlerView(stringValue(payload.FromHandlerType), stringValue(payload.FromHandlerID)),
				To:   handlerView(payload.HandlerType, payload.HandlerID),
			}
			trackedHandlerType, trackedHandlerID = payload.HandlerType, payload.HandlerID
		} else if payload.HandlerType != "" && payload.HandlerID != "" &&
			(payload.Action == "set_handler" || payload.Action == "accept") {
			view.HandlerChange = &ExperienceFeedbackHandlerChangeView{
				From: handlerView(trackedHandlerType, trackedHandlerID),
				To:   handlerView(payload.HandlerType, payload.HandlerID),
			}
			trackedHandlerType, trackedHandlerID = payload.HandlerType, payload.HandlerID
		}
		if len(payload.Changes) > 0 {
			view.Changes = append([]ExperienceFeedbackEventChangeView(nil), payload.Changes...)
		}
		setFeedbackEventIssues(&view, payload, issueRefs)
		setFeedbackEventAttachment(&view, payload, attachmentNames)
		eventViews = append(eventViews, view)
	}

	detail := ExperienceFeedbackDetailResponse{
		ExperienceFeedbackListItem: item,
		Body:                       row.Body,
		Events:                     eventViews,
		SourceIssues:               h.feedbackSourceIssues(r, row, sourceIDs),
		Attachments:                []ExperienceFeedbackAttachmentView{},
	}
	if row.SubmittedByType.Valid && row.SubmittedByID.Valid {
		submittedBy := &ExperienceFeedbackHandlerView{
			Type: row.SubmittedByType.String,
			ID:   uuidToString(row.SubmittedByID),
		}
		submittedBy.Name = names[feedbackActorRef{row.SubmittedByType.String, row.SubmittedByID}]
		detail.SubmittedBy = submittedBy
	}
	// Older feedback could persist an attachment URL in the body before the
	// attachment row gained feedback_id. Recover only those exact source files
	// so the legacy image remains visible without exposing unrelated uploads.
	knownAttachments := make(map[pgtype.UUID]struct{}, len(attachments))
	for _, a := range attachments {
		knownAttachments[a.ID] = struct{}{}
	}
	for _, attachmentID := range feedbackattachment.BodyAttachmentIDs(row.Body) {
		if _, known := knownAttachments[attachmentID]; known {
			continue
		}
		a, err := h.Queries.GetAttachmentByIDOnly(r.Context(), attachmentID)
		if err != nil || !feedbackattachment.CanRead(feedbackattachment.Reviewer, row, a) {
			continue
		}
		knownAttachments[a.ID] = struct{}{}
		attachments = append(attachments, a)
	}
	// Cache membership only. A feedback grant belongs to one file, never
	// to other attachments from the same workspace. Tasks use the file ID
	// for CLI metadata and cannot follow cross-workspace web links.
	member := map[pgtype.UUID]bool{acc.requestWS: true}
	for _, a := range attachments {
		if _, known := member[a.WorkspaceID]; !known {
			member[a.WorkspaceID] = h.feedbackWorkspaceMember(r, a.WorkspaceID)
		}
		view := experienceFeedbackAttachmentView(a)
		if !member[a.WorkspaceID] && (!canUseFeedbackWebLink(r, a.WorkspaceID) ||
			!acc.canReadHubFile(feedbackattachment.Reviewer, row, a)) {
			view.URL = ""
		}
		view.CanRemove = a.WorkspaceID == acc.requestWS && a.UploaderType == "member" &&
			uuidToString(a.UploaderID) == acc.viewerID && !isMachineCredentialActor(r)
		detail.Attachments = append(detail.Attachments, view)
	}
	return detail, true
}

func experienceFeedbackAttachmentView(a db.Attachment) ExperienceFeedbackAttachmentView {
	// The stored URL may be a private storage path (LocalStorage writes
	// /uploads/...). Serve the authenticated download route instead so the web
	// link works with the member session and re-signs on every hit.
	return ExperienceFeedbackAttachmentView{
		ID:          uuidToString(a.ID),
		Filename:    a.Filename,
		ContentType: a.ContentType,
		SizeBytes:   a.SizeBytes,
		URL:         util.AttachmentDownloadPath(uuidToString(a.ID)),
		CreatedAt:   timestampToString(a.CreatedAt),
	}
}

func (h *Handler) GetExperienceFeedbackTypes(w http.ResponseWriter, r *http.Request) {
	if !h.requireExperienceFeedbackV1(w, r) {
		return
	}
	workspaceID := chi.URLParam(r, "id")
	if _, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found"); !ok {
		return
	}
	types := []ExperienceFeedbackTypeView{
		{TypeKey: "problem", Label: "问题单", IDPrefix: "VERT-BUG"},
		{TypeKey: "optimization", Label: "优化单", IDPrefix: "VERT-IMPROVE"},
		{TypeKey: "requirement", Label: "需求单", IDPrefix: "VERT-FEAT"},
	}
	writeJSON(w, http.StatusOK, map[string]any{"types": types, "scenes": experienceFeedbackScenes})
}

func (h *Handler) ListExperienceFeedbackComments(w http.ResponseWriter, r *http.Request) {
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
	acc, ok := h.requireExperienceFeedbackAccess(w, r, wsUUID, uuidToString(member.UserID))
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
	rows, err := h.Queries.ListExperienceFeedbackComments(r.Context(), db.ListExperienceFeedbackCommentsParams{
		WorkspaceID: row.WorkspaceID,
		FeedbackID:  row.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list comments")
		return
	}
	refs := make([]feedbackActorRef, 0, len(rows))
	for _, c := range rows {
		refs = append(refs, feedbackActorRef{c.AuthorType, c.AuthorID})
	}
	names := h.feedbackActorNames(r, refs)
	commentIDs := make([]pgtype.UUID, 0, len(rows))
	for _, c := range rows {
		commentIDs = append(commentIDs, c.ID)
	}
	attachmentsByComment, ok := h.feedbackCommentAttachmentsByComment(r, acc, row, commentIDs)
	if !ok {
		writeError(w, http.StatusInternalServerError, "failed to list comments")
		return
	}
	out := make([]ExperienceFeedbackCommentView, 0, len(rows))
	for _, c := range rows {
		view := ExperienceFeedbackCommentView{
			ID:          uuidToString(c.ID),
			AuthorType:  c.AuthorType,
			AuthorID:    uuidToString(c.AuthorID),
			Content:     c.Content,
			CreatedAt:   timestampToString(c.CreatedAt),
			Attachments: attachmentsByComment[uuidToString(c.ID)],
		}
		view.AuthorName = names[feedbackActorRef{c.AuthorType, c.AuthorID}]
		out = append(out, view)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": out})
}

// feedbackCommentAttachmentsByComment loads the images of the given feedback
// comments, grouped by comment id, with URLs only where the viewer may read
// the file.
func (h *Handler) feedbackCommentAttachmentsByComment(
	r *http.Request,
	acc experienceFeedbackAccess,
	row db.ExperienceFeedback,
	commentIDs []pgtype.UUID,
) (map[string][]AttachmentResponse, bool) {
	if len(commentIDs) == 0 {
		return nil, true
	}
	rows, err := h.Queries.ListFeedbackCommentAttachments(r.Context(), commentIDs)
	if err != nil {
		return nil, false
	}
	grouped := make(map[pgtype.UUID][]db.Attachment, len(commentIDs))
	for _, a := range rows {
		if !a.FeedbackCommentID.Valid {
			continue
		}
		grouped[a.FeedbackCommentID] = append(grouped[a.FeedbackCommentID], a)
	}
	out := make(map[string][]AttachmentResponse, len(grouped))
	for id, list := range grouped {
		out[uuidToString(id)] = h.feedbackCommentAttachmentResponses(r, acc, row, list)
	}
	return out, true
}

// feedbackCommentAttachmentResponses renders comment images for the viewer.
// An image lives in the workspace that accepted the upload, which may differ
// from the feedback's storage workspace; files the viewer cannot read keep no
// URL. The access decision mirrors the feedback's own attachments: membership
// of the upload workspace, or a feedback grant for this exact file.
func (h *Handler) feedbackCommentAttachmentResponses(
	r *http.Request,
	acc experienceFeedbackAccess,
	row db.ExperienceFeedback,
	attachments []db.Attachment,
) []AttachmentResponse {
	if len(attachments) == 0 {
		return nil
	}
	mode := attachmentURLModeFromRequest(r)
	out := make([]AttachmentResponse, 0, len(attachments))
	member := map[pgtype.UUID]bool{acc.requestWS: true}
	for _, a := range attachments {
		if _, known := member[a.WorkspaceID]; !known {
			member[a.WorkspaceID] = h.feedbackWorkspaceMember(r, a.WorkspaceID)
		}
		resp := h.attachmentToResponse(a, mode)
		if !member[a.WorkspaceID] && (!canUseFeedbackWebLink(r, a.WorkspaceID) ||
			!acc.canReadHubFile(feedbackattachment.Reviewer, row, a)) {
			resp.URL = ""
			resp.DownloadURL = ""
			resp.MarkdownURL = ""
			resp.ThumbnailURL = ""
		}
		out = append(out, resp)
	}
	return out
}

type createExperienceFeedbackCommentRequest struct {
	Content       string   `json:"content"`
	AttachmentIDs []string `json:"attachment_ids"`
}

func (h *Handler) CreateExperienceFeedbackComment(w http.ResponseWriter, r *http.Request) {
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
	actor, ok := h.resolveFeedbackActor(w, r, workspaceID)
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
	var req createExperienceFeedbackCommentRequest
	if !decodeExperienceFeedbackBody(w, r, experienceFeedbackSmallBodyLimit, &req) {
		return
	}
	req.Content = strings.TrimSpace(req.Content)
	if utf8.RuneCountInString(req.Content) > experienceFeedbackCommentMaxChars {
		writeError(w, http.StatusBadRequest, "content too long")
		return
	}
	if len(req.AttachmentIDs) > experienceFeedbackCommentMaxAttachments {
		writeError(w, http.StatusBadRequest, "too many attachment_ids")
		return
	}
	attachmentIDs := make([]pgtype.UUID, 0, len(req.AttachmentIDs))
	seenAttachment := make(map[string]struct{}, len(req.AttachmentIDs))
	for _, raw := range req.AttachmentIDs {
		id, ok := parseAttachmentID(raw)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid attachment_ids")
			return
		}
		key := uuidToString(id)
		if _, seen := seenAttachment[key]; seen {
			continue
		}
		seenAttachment[key] = struct{}{}
		attachmentIDs = append(attachmentIDs, id)
	}
	// An image-only comment is valid; a text-only one still needs text.
	if req.Content == "" && len(attachmentIDs) == 0 {
		writeError(w, http.StatusBadRequest, "content required")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create comment")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)
	// Serialize with feedback deletion so an in-flight comment image cannot
	// bind itself to a feedback that no longer exists.
	if _, err := qtx.LockFeedbackLinks(r.Context(), db.LockFeedbackLinksParams{WorkspaceID: row.WorkspaceID, ID: row.ID}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "feedback not found")
		} else {
			writeError(w, http.StatusInternalServerError, "failed to create comment")
		}
		return
	}
	created, err := qtx.CreateExperienceFeedbackComment(r.Context(), db.CreateExperienceFeedbackCommentParams{
		WorkspaceID: row.WorkspaceID,
		FeedbackID:  row.ID,
		ParentID:    pgtype.UUID{},
		AuthorType:  actor.Type,
		AuthorID:    parseUUID(actor.ID),
		Content:     req.Content,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create comment")
		return
	}
	var boundAttachments []db.Attachment
	if len(attachmentIDs) > 0 {
		listed, err := qtx.ListAttachmentsByIDs(r.Context(), db.ListAttachmentsByIDsParams{
			AttachmentIds: attachmentIDs,
			WorkspaceID:   wsUUID,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create comment")
			return
		}
		byID := make(map[string]db.Attachment, len(listed))
		for _, a := range listed {
			byID[uuidToString(a.ID)] = a
		}
		for _, id := range attachmentIDs {
			a, ok := byID[uuidToString(id)]
			if !ok || !feedbackActorOwnsAttachment(a, actor) ||
				a.FeedbackID.Valid || a.FeedbackCommentID.Valid || feedbackattachment.HasOtherBinding(a) ||
				!experienceFeedbackCommentImageContentType(a.ContentType) ||
				a.SizeBytes > experienceFeedbackCommentAttachmentMaxBytes {
				writeError(w, http.StatusBadRequest, "invalid attachment_ids")
				return
			}
		}
		boundAttachments, err = qtx.BindAttachmentsToFeedbackComment(r.Context(), db.BindAttachmentsToFeedbackCommentParams{
			FeedbackID:        row.ID,
			FeedbackCommentID: created.ID,
			WorkspaceID:       wsUUID,
			AttachmentIds:     attachmentIDs,
			UploaderType:      actor.Type,
			UploaderID:        parseUUID(actor.ID),
			MaxBytes:          experienceFeedbackCommentAttachmentMaxBytes,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create comment")
			return
		}
		if len(boundAttachments) != len(attachmentIDs) {
			writeError(w, http.StatusBadRequest, "invalid attachment_ids")
			return
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create comment")
		return
	}
	view := ExperienceFeedbackCommentView{
		ID:          uuidToString(created.ID),
		AuthorType:  actor.Type,
		AuthorID:    actor.ID,
		Content:     created.Content,
		CreatedAt:   timestampToString(created.CreatedAt),
		Attachments: h.feedbackCommentAttachmentResponses(r, acc, row, boundAttachments),
	}
	view.AuthorName = h.fillExperienceFeedbackActorName(r, actor.Type, parseUUID(actor.ID))
	h.publishExperienceFeedbackChange(workspaceID, row.WorkspaceID, row.SourceWorkspaceID)
	h.notifyExperienceFeedbackMentioned(r.Context(), wsUUID, row, actor.Type, actor.ID, uuidToString(created.ID), created.Content)
	writeJSON(w, http.StatusCreated, view)
}

func (h *Handler) TransitionExperienceFeedback(w http.ResponseWriter, r *http.Request) {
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
	storageWS := row.WorkspaceID

	var req ExperienceFeedbackTransitionRequest
	if !decodeExperienceFeedbackBody(w, r, experienceFeedbackSmallBodyLimit, &req) {
		return
	}
	req.Action = strings.TrimSpace(req.Action)
	req.ToStatus = strings.TrimSpace(req.ToStatus)
	req.Note = strings.TrimSpace(req.Note)
	req.HandlerType = strings.TrimSpace(req.HandlerType)
	req.HandlerID = strings.TrimSpace(req.HandlerID)
	req.IssueID = strings.TrimSpace(req.IssueID)
	// A note is posted as a comment below, so it obeys the comment limit.
	if utf8.RuneCountInString(req.Note) > experienceFeedbackCommentMaxChars {
		writeError(w, http.StatusBadRequest, "note too long")
		return
	}

	if req.Action == "set_status" {
		// The list's workflow column sends the status the viewer picked; resolve
		// it to the action the state machine knows, so the two paths share one
		// transition table.
		resolved := ""
		for _, tr := range experienceFeedbackAvailableTransitions(row.Status) {
			if tr.ToStatus == req.ToStatus {
				resolved = tr.Action
				break
			}
		}
		if resolved == "" {
			writeError(w, http.StatusConflict, "invalid status transition")
			return
		}
		req.Action = resolved
	}
	toStatus, errMsg, ok := experienceFeedbackTransitionTarget(req.Action, req.ToStatus, row.Status)
	if !ok {
		writeError(w, http.StatusConflict, errMsg)
		return
	}
	// Accepting, assigning, moving, linking and handing over belong to hub
	// members. Everyone else may only decide the verification of their own
	// feedback; any other action is refused.
	if !acc.canManage() {
		isVerify := req.Action == "verify_pass" || req.Action == "verify_reject"
		if !isVerify || !acc.canVerify(row) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
	}
	assigning := req.Action == "set_handler" || (req.Action == "accept" && (req.HandlerType != "" || req.HandlerID != ""))
	var handlerID pgtype.UUID
	if assigning {
		// The feedback handler is always a person. Agents running a linked
		// task may change, but they never become the feedback handler.
		if req.HandlerType != "member" {
			writeError(w, http.StatusBadRequest, "invalid handler_type")
			return
		}
		handlerID, ok = parseUUIDOrBadRequest(w, req.HandlerID, "handler_id")
		if !ok {
			return
		}
		// Assignment belongs to the hub. Never infer a handler from the
		// caller's runtime or accept an ID from a different workspace.
		if code, msg := h.validateAssigneePair(r.Context(), r, uuidToString(storageWS), pgtype.Text{String: req.HandlerType, Valid: true}, handlerID); code != 0 {
			writeError(w, code, msg)
			return
		}
	}

	var linkedIssueID pgtype.UUID
	linkAction := req.Action == "link_issue" || req.Action == "add_issue" || req.Action == "remove_issue"
	if linkAction {
		if req.IssueID != "" {
			issue, ok := h.loadIssueForUserInWorkspace(w, r, req.IssueID, uuidToString(row.WorkspaceID))
			if !ok {
				return
			}
			linkedIssueID = issue.ID
		} else if req.Action != "link_issue" {
			writeError(w, http.StatusBadRequest, "issue_id required")
			return
		}
	}

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	// Issue updates lock the issue before the linked feedback. Match this order
	// so a concurrent deletion cannot commit between validation and linking.
	if linkedIssueID.Valid {
		if _, err := qtx.LockIssueForWrite(r.Context(), db.LockIssueForWriteParams{ID: linkedIssueID, WorkspaceID: storageWS}); err != nil {
			writeError(w, http.StatusConflict, "issue unavailable")
			return
		}
	}
	locked, err := qtx.LockFeedbackLinks(r.Context(), db.LockFeedbackLinksParams{WorkspaceID: storageWS, ID: row.ID})
	// The transition above is valid only for the status it was resolved
	// against. Link changes work in any state and use the locked row below.
	if err != nil || (!linkAction && locked.Status != row.Status) {
		writeError(w, http.StatusConflict, "feedback changed, refresh to try again")
		return
	}
	row = locked
	if row.LinkedIssueID.Valid && assigning {
		writeError(w, http.StatusConflict, "change the assignee on the primary issue")
		return
	}
	fromStatus := row.Status
	updated := row
	switch req.Action {
	case "accept":
		if req.HandlerType == "" && req.HandlerID == "" {
			u, err := qtx.UpdateExperienceFeedbackStatus(r.Context(), db.UpdateExperienceFeedbackStatusParams{
				WorkspaceID: storageWS,
				ID:          row.ID,
				Status:      "accepted",
			})
			if err != nil {
				writeError(w, http.StatusConflict, "cannot accept feedback")
				return
			}
			updated = u
		} else {
			u, err := qtx.UpdateExperienceFeedbackAccepted(r.Context(), db.UpdateExperienceFeedbackAcceptedParams{
				WorkspaceID: storageWS,
				ID:          row.ID,
				HandlerType: pgtype.Text{String: req.HandlerType, Valid: true},
				HandlerID:   handlerID,
			})
			if err != nil {
				writeError(w, http.StatusConflict, "cannot accept feedback")
				return
			}
			updated = u
		}
	case "set_handler":
		u, err := qtx.UpdateExperienceFeedbackHandler(r.Context(), db.UpdateExperienceFeedbackHandlerParams{
			WorkspaceID: storageWS,
			ID:          row.ID,
			HandlerType: pgtype.Text{String: req.HandlerType, Valid: true},
			HandlerID:   handlerID,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update handler")
			return
		}
		updated = u
	case "link_issue", "add_issue", "remove_issue":
		params := changeFeedbackLinks(locked, req.Action, linkedIssueID)
		u, err := qtx.SetFeedbackLinks(r.Context(), params)
		if err != nil {
			writeError(w, http.StatusConflict, "cannot link issue")
			return
		}
		updated = u
	case "decline":
		u, err := qtx.UpdateExperienceFeedbackStatus(r.Context(), db.UpdateExperienceFeedbackStatusParams{
			WorkspaceID: storageWS,
			ID:          row.ID,
			Status:      "declined",
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update feedback")
			return
		}
		updated = u
	default:
		u, err := qtx.UpdateExperienceFeedbackStatus(r.Context(), db.UpdateExperienceFeedbackStatusParams{
			WorkspaceID: storageWS,
			ID:          row.ID,
			Status:      toStatus,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update feedback")
			return
		}
		updated = u
	}

	// The timeline shows what changed: record the handler before/after and
	// the previous primary task, not only the action name.
	payload := map[string]any{"action": req.Action}
	if req.Note != "" {
		payload["note"] = req.Note
	}
	recordFeedbackHandlerChange(payload, row, updated, assigning)
	if !assigning && req.IssueID != "" {
		payload["issue_id"] = req.IssueID
	}
	if req.Action == "link_issue" {
		// An explicit empty value says that no task was linked before.
		payload["from_issue_id"] = uuidToString(row.LinkedIssueID)
	}
	payloadBytes, _ := json.Marshal(payload)
	eventKind := "status_change"
	if req.Action == "set_handler" {
		eventKind = "assignment"
	}
	statusEvent := eventKind == "status_change" && fromStatus != updated.Status
	if _, err := qtx.CreateExperienceFeedbackEvent(r.Context(), db.CreateExperienceFeedbackEventParams{
		WorkspaceID: storageWS,
		FeedbackID:  row.ID,
		Kind:        eventKind,
		ActorType:   actor.Type,
		ActorID:     parseUUID(actor.ID),
		FromStatus:  pgtype.Text{String: fromStatus, Valid: statusEvent},
		ToStatus:    pgtype.Text{String: updated.Status, Valid: statusEvent},
		Payload:     payloadBytes,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	// The event payload is not shown to anyone, so a note (why a fix did not
	// work, why the feedback was declined) also becomes a comment by the actor.
	var noteComment db.ExperienceFeedbackComment
	if req.Note != "" {
		noteComment, err = qtx.CreateExperienceFeedbackComment(r.Context(), db.CreateExperienceFeedbackCommentParams{
			WorkspaceID: storageWS,
			FeedbackID:  row.ID,
			AuthorType:  actor.Type,
			AuthorID:    parseUUID(actor.ID),
			Content:     req.Note,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update feedback")
			return
		}
	}

	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}

	h.publishExperienceFeedbackChange(workspaceID, storageWS, row.SourceWorkspaceID)
	if req.Note != "" {
		h.notifyExperienceFeedbackMentioned(r.Context(), wsUUID, row, actor.Type, actor.ID, uuidToString(noteComment.ID), noteComment.Content)
	}
	item := h.experienceFeedbackItems(r, acc, []db.ExperienceFeedback{updated})[0]
	writeJSON(w, http.StatusOK, item)
}

// experienceFeedbackAvailableTransitions lists the statuses a viewer may move
// the feedback to, in the order the workflow column should offer them. Every
// workspace member gets the same list: the forward edge(s) of the current
// state plus a rollback to the initial state (and other earlier states).
func experienceFeedbackAvailableTransitions(status string) []ExperienceFeedbackTransitionOption {
	out := make([]ExperienceFeedbackTransitionOption, 0, 8)
	seen := make(map[string]bool, 8)
	add := func(toStatus, action string) {
		if seen[toStatus] {
			return
		}
		seen[toStatus] = true
		out = append(out, ExperienceFeedbackTransitionOption{ToStatus: toStatus, Action: action})
	}
	switch status {
	case "pending":
		add("accepted", "accept")
		add("declined", "decline")
	case "accepted":
		add("in_progress", "start_progress")
	case "in_progress":
		add("awaiting_verification", "request_verification")
	case "awaiting_verification":
		add("closed", "verify_pass")
		add("in_progress", "verify_reject")
	}
	// Any state may roll back to an earlier state, including the initial
	// 待处理, and a terminal feedback can be reopened the same way.
	for _, target := range experienceFeedbackRollbackTargets(status) {
		add(target, "rollback")
	}
	return out
}

// experienceFeedbackRollbackTargets lists the states a feedback may roll back
// to from `status`, nearest first. Every non-initial state can always reach
// the initial 待处理.
func experienceFeedbackRollbackTargets(status string) []string {
	switch status {
	case "accepted":
		return []string{"pending"}
	case "in_progress":
		return []string{"accepted", "pending"}
	case "awaiting_verification":
		return []string{"in_progress", "accepted", "pending"}
	case "closed":
		return []string{"awaiting_verification", "in_progress", "accepted", "pending"}
	case "declined":
		return []string{"pending"}
	default:
		return nil
	}
}

func experienceFeedbackCanRollback(fromStatus, toStatus string) bool {
	for _, target := range experienceFeedbackRollbackTargets(fromStatus) {
		if target == toStatus {
			return true
		}
	}
	return false
}

func experienceFeedbackTransitionTarget(action, requestedToStatus, status string) (toStatus string, errMsg string, ok bool) {
	switch action {
	case "accept":
		if status != "pending" {
			return "", "invalid status transition", false
		}
		return "accepted", "", true
	case "decline":
		if status != "pending" {
			return "", "invalid status transition", false
		}
		return "declined", "", true
	case "start_progress":
		if status != "accepted" {
			return "", "invalid status transition", false
		}
		return "in_progress", "", true
	case "request_verification":
		if status != "in_progress" {
			return "", "invalid status transition", false
		}
		return "awaiting_verification", "", true
	case "verify_pass":
		if status != "awaiting_verification" {
			return "", "invalid status transition", false
		}
		return "closed", "", true
	case "verify_reject":
		if status != "awaiting_verification" {
			return "", "invalid status transition", false
		}
		return "in_progress", "", true
	case "rollback":
		if !experienceFeedbackCanRollback(status, requestedToStatus) {
			return "", "invalid status transition", false
		}
		return requestedToStatus, "", true
	case "set_handler":
		// A handler can be set or changed in any state, including closed and
		// declined feedback.
		return status, "", true
	case "link_issue", "add_issue", "remove_issue":
		// A task can be bound or changed in any state, terminal ones included.
		return status, "", true
	default:
		return "", "unknown action", false
	}
}

type updateExperienceFeedbackContentRequest struct {
	Title    string  `json:"title"`
	Body     string  `json:"body"`
	SceneKey string  `json:"scene_key"`
	TypeKey  *string `json:"type_key"`
}

// UpdateExperienceFeedbackContent uses the same edit permission for content
// and classification. Older clients omit type_key and keep the current type.
func (h *Handler) UpdateExperienceFeedbackContent(w http.ResponseWriter, r *http.Request) {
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
	if !acc.canEdit(row) {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	storageWS := row.WorkspaceID

	var req updateExperienceFeedbackContentRequest
	if !decodeExperienceFeedbackBody(w, r, experienceFeedbackContentBodyLimit, &req) {
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Body = strings.TrimSpace(req.Body)
	req.SceneKey = strings.TrimSpace(req.SceneKey)
	var newType pgtype.Text
	if req.TypeKey != nil {
		newType = pgtype.Text{String: strings.TrimSpace(*req.TypeKey), Valid: true}
		if !validExperienceFeedbackTypeKey(newType.String) {
			writeError(w, http.StatusBadRequest, "invalid feedback type")
			return
		}
	}
	if !validExperienceFeedbackFields(req.Title, req.Body, req.SceneKey) {
		writeError(w, http.StatusBadRequest, "invalid feedback fields")
		return
	}

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	// Compare with the locked row: another edit may have committed since the
	// permission check read it, and the history must show what this one replaced.
	row, err = qtx.LockFeedbackLinks(r.Context(), db.LockFeedbackLinksParams{WorkspaceID: storageWS, ID: row.ID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "feedback not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	changes := feedbackContentChanges(row, req.Title, req.Body, req.SceneKey, newType)
	if len(changes) == 0 {
		// Release the connection before the response queries need one.
		_ = tx.Rollback(r.Context())
		writeJSON(w, http.StatusOK, h.experienceFeedbackItems(r, acc, []db.ExperienceFeedback{row})[0])
		return
	}
	updated, err := qtx.UpdateExperienceFeedbackContent(r.Context(), db.UpdateExperienceFeedbackContentParams{
		WorkspaceID: storageWS,
		ID:          row.ID,
		Title:       req.Title,
		Body:        req.Body,
		SceneKey:    req.SceneKey,
		NewTypeKey:  newType,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	if err := h.feedbackImages().BindNew(r.Context(), qtx, updated, row.Body, wsUUID, actor.imageAuthor(), experienceFeedbackMaxCreateAttachments); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to bind feedback images")
		return
	}
	editPayload, _ := json.Marshal(map[string]any{"action": "updated", "changes": changes})
	if _, err := qtx.CreateExperienceFeedbackEvent(r.Context(), db.CreateExperienceFeedbackEventParams{
		WorkspaceID: storageWS,
		FeedbackID:  row.ID,
		Kind:        "system",
		ActorType:   actor.Type,
		ActorID:     parseUUID(actor.ID),
		Payload:     editPayload,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update feedback")
		return
	}

	h.publishExperienceFeedbackChange(workspaceID, storageWS, row.SourceWorkspaceID)
	item := h.experienceFeedbackItems(r, acc, []db.ExperienceFeedback{updated})[0]
	writeJSON(w, http.StatusOK, item)
}

// DeleteExperienceFeedbackItem removes a feedback and everything hanging off
// it. There are no foreign keys (see migration 90878), so the application owns
// the cascade.
func (h *Handler) DeleteExperienceFeedbackItem(w http.ResponseWriter, r *http.Request) {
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
	acc, ok := h.requireExperienceFeedbackAccess(w, r, wsUUID, uuidToString(member.UserID))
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
	if !acc.canEdit(row) {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	storageWS := row.WorkspaceID

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	if _, err := qtx.LockFeedbackLinks(r.Context(), db.LockFeedbackLinksParams{WorkspaceID: storageWS, ID: row.ID}); err != nil {
		writeError(w, http.StatusConflict, "feedback unavailable")
		return
	}
	if err := qtx.DeleteExperienceFeedbackCommentsByFeedback(r.Context(), db.DeleteExperienceFeedbackCommentsByFeedbackParams{
		WorkspaceID: storageWS,
		FeedbackID:  row.ID,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	if err := qtx.DeleteExperienceFeedbackEventsByFeedback(r.Context(), db.DeleteExperienceFeedbackEventsByFeedbackParams{
		WorkspaceID: storageWS,
		FeedbackID:  row.ID,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	attachmentURLs, err := qtx.DeleteFeedbackAttachments(r.Context(), row.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	if err := qtx.DeleteExperienceFeedbackIdempotencyByFeedback(r.Context(), row.ID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	if err := qtx.DeleteExperienceFeedback(r.Context(), db.DeleteExperienceFeedbackParams{
		WorkspaceID: storageWS,
		ID:          row.ID,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete feedback")
		return
	}
	// Only drop the stored objects once the rows are really gone.
	h.deleteS3Objects(r.Context(), attachmentURLs)
	h.publishExperienceFeedbackChange(workspaceID, storageWS, row.SourceWorkspaceID)
	w.WriteHeader(http.StatusNoContent)
}

type addExperienceFeedbackAttachmentRequest struct {
	AttachmentID string `json:"attachment_id"`
}

// AddExperienceFeedbackAttachment binds an already uploaded attachment to a
// feedback. The upload itself goes through POST /api/upload-file, which only
// creates an unbound row; binding here is what ties it to the feedback.
func (h *Handler) AddExperienceFeedbackAttachment(w http.ResponseWriter, r *http.Request) {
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
	actor, ok := h.resolveFeedbackActor(w, r, workspaceID)
	if !ok {
		return
	}
	acc, ok := h.requireExperienceFeedbackAccess(w, r, wsUUID, uuidToString(member.UserID))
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
	if !acc.canEdit(row) {
		writeError(w, http.StatusForbidden, "cannot edit this feedback")
		return
	}
	storageWS := row.WorkspaceID
	var req addExperienceFeedbackAttachmentRequest
	if !decodeExperienceFeedbackBody(w, r, experienceFeedbackSmallBodyLimit, &req) {
		return
	}
	attachmentID, ok := parseAttachmentID(req.AttachmentID)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid attachment_id")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to attach file")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)
	// Serialize with feedback deletion so an in-flight upload cannot
	// attach itself to a row that no longer exists.
	if _, err := qtx.LockFeedbackLinks(r.Context(), db.LockFeedbackLinksParams{WorkspaceID: storageWS, ID: row.ID}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "feedback not found")
		} else {
			writeError(w, http.StatusInternalServerError, "failed to attach file")
		}
		return
	}
	bound, err := qtx.BindAttachmentToFeedback(r.Context(), db.BindAttachmentToFeedbackParams{
		UploaderType: actor.Type, UploaderID: parseUUID(actor.ID),
		ID:          attachmentID,
		WorkspaceID: wsUUID,
		FeedbackID:  row.ID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusBadRequest, "attachment not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to attach file")
		return
	}
	if _, err := qtx.CreateExperienceFeedbackEvent(r.Context(), db.CreateExperienceFeedbackEventParams{
		WorkspaceID: storageWS,
		FeedbackID:  row.ID,
		Kind:        "system",
		ActorType:   actor.Type,
		ActorID:     parseUUID(actor.ID),
		Payload:     feedbackAttachmentPayload("attachment_added", uuidToString(bound.ID), bound.Filename),
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to attach file")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to attach file")
		return
	}
	h.publishExperienceFeedbackChange(workspaceID, storageWS, row.SourceWorkspaceID)
	writeJSON(w, http.StatusCreated, experienceFeedbackAttachmentView(bound))
}
