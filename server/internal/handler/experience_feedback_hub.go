package handler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// defaultExperienceFeedbackHubSlug is the workspace every experience feedback
// is stored in unless the deployment configures another one through
// EXPERIENCE_FEEDBACK_HUB_WORKSPACE_SLUG.
const defaultExperienceFeedbackHubSlug = "vertex-ai"

// feedbackHubCacheTTL bounds how long a resolved hub is reused. A hub
// workspace that is created, renamed or deleted while the server runs takes
// effect within this window instead of waiting for a restart.
const feedbackHubCacheTTL = 30 * time.Second

var feedbackAttachmentURLPattern = regexp.MustCompile(`(?i)(?:https?://[^)\s]+)?/api/attachments/[0-9a-f-]{36}/download(?:[?#][^)\s]*)?`)

// feedbackHubCache remembers which workspace the configured hub slug resolved
// to, so a request does not look the hub up again. The answer expires after
// feedbackHubCacheTTL; changing the slug (tests do) resolves it again at once.
type feedbackHubCache struct {
	mu       sync.Mutex
	resolved bool
	slug     string
	ws       db.Workspace
	enabled  bool
	at       time.Time
	// now is the clock; nil means time.Now. Tests replace it.
	now func() time.Time
}

func (c *feedbackHubCache) clock() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

// errExperienceFeedbackHubUnavailable is returned when the hub lookup fails
// for a reason other than the hub not existing. Callers fail closed with 503
// instead of storing feedback outside the hub.
var errExperienceFeedbackHubUnavailable = errors.New("experience feedback hub unavailable")

func (h *Handler) experienceFeedbackHubSlug() string {
	slug := strings.TrimSpace(h.cfg.ExperienceFeedbackHubSlug)
	if slug == "" {
		slug = defaultExperienceFeedbackHubSlug
	}
	return slug
}

// experienceFeedbackHubWorkspace resolves the hub workspace that stores every
// experience feedback. It returns enabled=false only when the configured slug
// (or the default) names no workspace; callers then fall back to the
// workspace-scoped behaviour they had before the hub existed. Any other lookup
// failure is an error, so a transient database problem never silently stores
// feedback where the hub cannot see it.
func (h *Handler) experienceFeedbackHubWorkspace(ctx context.Context) (db.Workspace, bool, error) {
	slug := h.experienceFeedbackHubSlug()
	cache := h.feedbackHub
	if cache != nil {
		cache.mu.Lock()
		defer cache.mu.Unlock()
		if cache.resolved && cache.slug == slug && cache.clock().Sub(cache.at) < feedbackHubCacheTTL {
			return cache.ws, cache.enabled, nil
		}
	}
	ws, err := h.Queries.GetWorkspaceBySlug(ctx, slug)
	enabled := true
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		ws, enabled = db.Workspace{}, false
	case err != nil:
		return db.Workspace{}, false, fmt.Errorf("%w: %v", errExperienceFeedbackHubUnavailable, err)
	case !ws.ID.Valid:
		ws, enabled = db.Workspace{}, false
	}
	if cache != nil {
		// Log only when the answer changes, not on every refresh.
		changed := !cache.resolved || cache.slug != slug || cache.enabled != enabled || cache.ws.ID != ws.ID
		cache.resolved, cache.slug, cache.ws, cache.enabled, cache.at = true, slug, ws, enabled, cache.clock()
		if changed {
			slog.Info("experience feedback hub resolved", "slug", slug, "enabled", enabled, "workspace_id", uuidToString(ws.ID))
		}
	}
	return ws, enabled, nil
}

// ResolveExperienceFeedbackHub resolves the hub at startup so the log
// states which hub is in effect. A failure is logged and left unresolved;
// the first feedback request retries it.
func (h *Handler) ResolveExperienceFeedbackHub(ctx context.Context) {
	if _, _, err := h.experienceFeedbackHubWorkspace(ctx); err != nil {
		slog.Warn("resolve experience feedback hub failed", "slug", h.experienceFeedbackHubSlug(), "error", err)
	}
}

// experienceFeedbackAccess is the viewer's standing over experience feedback
// for one request. Requests still arrive scoped to the workspace in the URL
// (requestWS), while the rows live in the hub (storageWS).
type experienceFeedbackAccess struct {
	requestWS   pgtype.UUID
	storageWS   pgtype.UUID
	viewerID    string
	hubEnabled  bool
	isHub       bool
	isHubMember bool
	hubSlug     string
}

// experienceFeedbackAccessFor computes the viewer's standing for a request.
// Without a resolvable hub every member manages the workspace's own feedback,
// which is exactly the pre-hub behaviour. It fails when the hub lookup fails.
func (h *Handler) experienceFeedbackAccessFor(r *http.Request, requestWS pgtype.UUID, viewerID string) (experienceFeedbackAccess, error) {
	acc := experienceFeedbackAccess{
		requestWS:   requestWS,
		storageWS:   requestWS,
		viewerID:    viewerID,
		isHub:       true,
		isHubMember: true,
	}
	hub, ok, err := h.experienceFeedbackHubWorkspace(r.Context())
	if err != nil {
		return experienceFeedbackAccess{}, err
	}
	if !ok {
		return acc, nil
	}
	acc.hubEnabled = true
	acc.storageWS = hub.ID
	acc.hubSlug = hub.Slug
	acc.isHub = hub.ID == requestWS
	acc.isHubMember = acc.isHub
	if !acc.isHub {
		acc.isHubMember = h.feedbackWorkspaceMember(r, hub.ID)
	}
	return acc, nil
}

// requireExperienceFeedbackAccess is experienceFeedbackAccessFor for a
// handler: it answers 503 when the hub cannot be resolved.
func (h *Handler) requireExperienceFeedbackAccess(w http.ResponseWriter, r *http.Request, requestWS pgtype.UUID, viewerID string) (experienceFeedbackAccess, bool) {
	acc, err := h.experienceFeedbackAccessFor(r, requestWS, viewerID)
	if err != nil {
		slog.Warn("resolve experience feedback hub failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusServiceUnavailable, "feedback hub unavailable")
		return experienceFeedbackAccess{}, false
	}
	return acc, true
}

// A cross-workspace feedback does not extend the scope of a machine or
// workspace-bound credential. Check membership again in the target workspace.
func (h *Handler) feedbackWorkspaceMember(r *http.Request, ws pgtype.UUID) bool {
	id := uuidToString(ws)
	if !ws.Valid || isMachineCredentialActor(r) || patBoundToOtherWorkspace(r, id) {
		return false
	}
	member, err := h.getWorkspaceMember(r.Context(), requestUserID(r), id)
	return err == nil && !projectaccess.IsGuestRole(member.Role)
}

// feedbackAttachmentForHubTask resolves a metadata miss for a task bound to
// the feedback hub. Never use the runtime owner's source workspace membership
// or a link in the feedback body as authorization.
func (h *Handler) feedbackAttachmentForHubTask(r *http.Request, ws, id pgtype.UUID) (db.Attachment, error) {
	ctx := r.Context()
	if !isTaskTokenRequest(r) || !featureflags.ExperienceFeedbackV1Enabled(ctx, h.FeatureFlags) {
		return db.Attachment{}, pgx.ErrNoRows
	}
	userID := requestUserID(r)
	acc, err := h.experienceFeedbackAccessFor(r, ws, userID)
	if err != nil {
		return db.Attachment{}, err
	}
	if !acc.hubEnabled || !acc.isHub {
		return db.Attachment{}, pgx.ErrNoRows
	}
	// The generic attachment route permits guests, but feedback does not.
	// Recheck membership with the role cap for all people behind the run.
	member, err := h.getWorkspaceMember(ctx, userID, uuidToString(ws))
	if err != nil || projectaccess.IsGuestRole(member.Role) {
		return db.Attachment{}, pgx.ErrNoRows
	}
	att, err := h.Queries.GetAttachmentByIDOnly(ctx, id)
	if err != nil {
		return db.Attachment{}, err
	}
	if !att.FeedbackID.Valid || feedbackAttachmentHasOtherBinding(att) {
		return db.Attachment{}, pgx.ErrNoRows
	}
	row, err := h.Queries.GetExperienceFeedbackByID(ctx, db.GetExperienceFeedbackByIDParams{
		WorkspaceID: acc.storageWS, ID: att.FeedbackID,
	})
	if err != nil {
		return db.Attachment{}, err
	}
	if !row.SourceWorkspaceID.Valid || row.SourceWorkspaceID != att.WorkspaceID ||
		!feedbackAttachmentVisibleFromHubAccess(acc, row, att) {
		return db.Attachment{}, pgx.ErrNoRows
	}
	return att, nil
}

// canReadFeedbackAttachmentFromHub grants a hub member access to an attachment
// that is explicitly bound to a feedback row they can already read. It does
// not grant access to arbitrary files in the source workspace, and it does not
// apply to machine or workspace-bound credentials.
func (h *Handler) canReadFeedbackAttachmentFromHub(r *http.Request, att db.Attachment, userID string) bool {
	if !featureflags.ExperienceFeedbackV1Enabled(r.Context(), h.FeatureFlags) ||
		userID == "" || isMachineCredentialActor(r) ||
		patBoundToOtherWorkspace(r, uuidToString(att.WorkspaceID)) {
		return false
	}
	// The feedback is stored in the hub, while the attachment remains in the
	// workspace that accepted the upload. Resolve the hub instead of assuming
	// both IDs are the same.
	hub, ok, err := h.experienceFeedbackHubWorkspace(r.Context())
	if err != nil || !ok {
		return false
	}
	rows := make([]db.ExperienceFeedback, 0, 1)
	if att.FeedbackID.Valid {
		row, err := h.Queries.GetExperienceFeedbackByID(r.Context(), db.GetExperienceFeedbackByIDParams{
			WorkspaceID: hub.ID,
			ID:          att.FeedbackID,
		})
		if err != nil {
			return false
		}
		rows = append(rows, row)
	} else if att.UploaderType == "member" && att.UploaderID.Valid {
		legacyRows, err := h.Queries.ListExperienceFeedbackByLegacyAttachment(r.Context(), db.ListExperienceFeedbackByLegacyAttachmentParams{
			WorkspaceID:       hub.ID,
			SourceWorkspaceID: att.WorkspaceID,
			ReporterUserID:    att.UploaderID,
			AttachmentPath:    pgtype.Text{String: util.AttachmentDownloadPath(uuidToString(att.ID)), Valid: true},
		})
		if err != nil {
			return false
		}
		rows = append(rows, legacyRows...)
	}
	acc, err := h.experienceFeedbackAccessFor(r, att.WorkspaceID, userID)
	if err != nil || !acc.hubEnabled || !acc.isHubMember {
		return false
	}
	for _, row := range rows {
		if feedbackAttachmentBelongsToRow(row, att) && acc.canSee(row) {
			return true
		}
	}
	return false
}

// canReadLinkedIssueAttachment grants a viewer outside the hub read access to
// a file explicitly bound to a task linked from feedback in their own source
// workspace (VTX-452). The read-only linked-task view shows the task's
// description and timeline, including images in them; the file itself stays
// in the hub workspace, so membership there cannot be required. Only files
// attached to the linked task or its comments are covered — never arbitrary
// hub files — and hidden-project tasks stay invisible.
func (h *Handler) canReadLinkedIssueAttachment(r *http.Request, att db.Attachment, userID string) bool {
	if !featureflags.ExperienceFeedbackV1Enabled(r.Context(), h.FeatureFlags) ||
		userID == "" || isMachineCredentialActor(r) || att.SourceContextID.Valid ||
		patBoundToOtherWorkspace(r, uuidToString(att.WorkspaceID)) {
		return false
	}
	hub, ok, err := h.experienceFeedbackHubWorkspace(r.Context())
	if err != nil || !ok || att.WorkspaceID != hub.ID {
		return false
	}
	issueID, ok := h.attachmentLinkedIssueID(r.Context(), att)
	if !ok {
		return false
	}
	sources, err := h.Queries.ListFeedbackSourcesLinkedToIssue(r.Context(), db.ListFeedbackSourcesLinkedToIssueParams{
		WorkspaceID: hub.ID,
		IssueID:     issueID,
	})
	if err != nil {
		return false
	}
	linked := false
	for _, source := range sources {
		if source.Valid && h.feedbackWorkspaceMember(r, source) {
			linked = true
			break
		}
	}
	if !linked {
		return false
	}
	hidden, err := h.hiddenProjects(r, uuidToString(hub.ID))
	if err != nil {
		return false
	}
	inHidden, err := h.attachmentInHiddenProject(r.Context(), hidden, att)
	if err != nil || inHidden {
		return false
	}
	return true
}

// attachmentLinkedIssueID resolves the task an attachment belongs to: its
// own issue_id, or the issue of the comment it is bound to. A row whose
// issue_id and comment disagree is rejected rather than trusted.
func (h *Handler) attachmentLinkedIssueID(ctx context.Context, att db.Attachment) (pgtype.UUID, bool) {
	if att.CommentID.Valid {
		comment, err := h.Queries.GetComment(ctx, att.CommentID)
		if err != nil || !comment.IssueID.Valid {
			return pgtype.UUID{}, false
		}
		if att.IssueID.Valid && att.IssueID != comment.IssueID {
			return pgtype.UUID{}, false
		}
		return comment.IssueID, true
	}
	if att.IssueID.Valid {
		return att.IssueID, true
	}
	return pgtype.UUID{}, false
}

func feedbackAttachmentVisibleFromHubAccess(acc experienceFeedbackAccess, row db.ExperienceFeedback, att db.Attachment) bool {
	return acc.hubEnabled && acc.isHubMember && acc.canSee(row) && feedbackAttachmentBelongsToRow(row, att)
}

// feedbackAttachmentBelongsToRow accepts current bindings and a narrow legacy
// shape from before feedback_id was populated. Legacy rows are accepted only
// when the body names the exact stable attachment URL, the file lives in the
// source workspace, and the reporter uploaded it. This does not turn every
// unbound upload into a feedback attachment.
func feedbackAttachmentBelongsToRow(row db.ExperienceFeedback, att db.Attachment) bool {
	if att.FeedbackID.Valid {
		return att.FeedbackID == row.ID
	}
	if !row.SourceWorkspaceID.Valid || att.WorkspaceID != row.SourceWorkspaceID ||
		att.UploaderType != "member" || !att.UploaderID.Valid ||
		att.UploaderID != row.ReporterUserID {
		return false
	}
	return feedbackBodyReferencesAttachment(row.Body, att.ID)
}

func feedbackBodyReferencesAttachment(body string, attachmentID pgtype.UUID) bool {
	want := uuidToString(attachmentID)
	if want == "" {
		return false
	}
	for _, raw := range feedbackAttachmentURLPattern.FindAllString(body, -1) {
		if got, ok := util.AttachmentIDFromDownloadURL(raw); ok && strings.EqualFold(got, want) {
			return true
		}
	}
	return false
}

// canManage reports whether the viewer may accept, assign, move, link or hand
// over feedback. Only hub members may, and only from the hub itself: the
// issues, members and projects those actions pick from belong to the hub, so
// a hub member browsing from another workspace manages nothing there and is
// pointed to the hub instead.
func (a experienceFeedbackAccess) canManage() bool { return a.isHubMember && a.isHub }

// seesHub reports whether the viewer is a member of the hub workspace. It
// governs hub-only affordances (managing, hub links, task-derived details),
// not how much feedback the list shows.
func (a experienceFeedbackAccess) seesHub() bool { return a.isHubMember }

// readsWholeHub reports whether the viewer reads every feedback in the hub:
// only from the hub workspace itself. From any other workspace the viewer
// sees its visible slice — feedback sourced from that workspace plus what
// they reported themselves — even when they are a hub member (VTX-452).
func (a experienceFeedbackAccess) readsWholeHub() bool { return a.isHub }

// canSee reports whether the viewer may read this row: from the hub
// workspace, every feedback in the hub; from any other workspace, only
// feedback created in that workspace. Who reported it does not widen this —
// feedback created in the hub stays in the hub (VTX-452).
func (a experienceFeedbackAccess) canSee(row db.ExperienceFeedback) bool {
	if a.readsWholeHub() {
		return true
	}
	return row.SourceWorkspaceID.Valid && row.SourceWorkspaceID == a.requestWS
}

// canEdit reports whether the viewer may edit or delete this row: managers
// any row, everyone else only what they reported.
func (a experienceFeedbackAccess) canEdit(row db.ExperienceFeedback) bool {
	if a.canManage() {
		return true
	}
	return uuidToString(row.ReporterUserID) == a.viewerID
}

// canVerify reports whether the viewer may pass or reject this feedback at the
// verification step: managers any feedback, everyone else only their own.
func (a experienceFeedbackAccess) canVerify(row db.ExperienceFeedback) bool {
	return a.canEdit(row)
}

// experienceFeedbackVerifyTransitions is the subset of transitions a reporter
// outside the hub may still perform: the verification decision on their own
// feedback.
func experienceFeedbackVerifyTransitions() []ExperienceFeedbackTransitionOption {
	return []ExperienceFeedbackTransitionOption{
		{ToStatus: "closed", Action: "verify_pass"},
		{ToStatus: "in_progress", Action: "verify_reject"},
	}
}

// publishExperienceFeedbackChange notifies viewers on the request workspace,
// the hub that stores the row and the workspace the feedback was submitted
// from, since a page open in any of them shows the feedback. Clients refresh
// on this event instead of polling.
func (h *Handler) publishExperienceFeedbackChange(requestWorkspaceID string, storageWS, sourceWS pgtype.UUID) {
	h.publishFeedbackChange(requestWorkspaceID)
	sent := map[string]bool{requestWorkspaceID: true}
	for _, ws := range []pgtype.UUID{storageWS, sourceWS} {
		if s := uuidToString(ws); s != "" && !sent[s] {
			sent[s] = true
			h.publishFeedbackChange(s)
		}
	}
}
