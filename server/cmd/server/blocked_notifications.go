package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"slices"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/integrations/channel"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type blockedNotifier struct {
	q      *db.Queries
	appURL string
	email  func(context.Context, string, service.BlockedIssueNotice) error
	lark   func(context.Context, pgtype.UUID, pgtype.UUID, string, string) error
	// welink is the third channel of VTX-409 A-2: it writes the workspace's
	// blocked_task WeLink queue rows (one per policy recipient). Nil leaves
	// the channel off.
	welink func(context.Context, welinkBlockedJob) error
	// retryDelay separates the two attempts of a failed channel.
	retryDelay time.Duration
}

// welinkBlockedJob carries what the WeLink hook needs to enqueue a blocked
// task notification for a workspace's policy recipients.
type welinkBlockedJob struct {
	workspaceID   string
	workspaceName string
	issueID       string
	identifier    string
	title         string
	link          string
	allow         func(context.Context, string) (bool, error)
}

func startBlockedNotices(ctx context.Context, bus *events.Bus, q *db.Queries, h *handler.Handler) {
	n := blockedNotifier{q: q, appURL: appURLFromEnv(), retryDelay: time.Second}
	if h.EmailService != nil {
		n.email = h.EmailService.SendBlockedIssueNotice
	}
	if h.LarkInstallations != nil && h.LarkAPIClient != nil {
		n.lark = func(ctx context.Context, ws, user pgtype.UUID, text, id string) error {
			return h.LarkInstallations.SendMemberNotice(ctx, h.LarkAPIClient, ws, user, text, id)
		}
	}
	if h.WelinkConfig.UpstreamMode != "disabled" {
		cfg := h.WelinkConfig
		pool := h.DB
		n.welink = func(ctx context.Context, job welinkBlockedJob) error {
			_, err := welink.EnqueueBlockedTask(ctx, pool, cfg, welink.Workspace{ID: job.workspaceID, Name: job.workspaceName}, job.issueID, job.identifier, job.title, job.link, job.allow, time.Now())
			return err
		}
	}
	jobs := subscribeBlockedNotices(bus)
	for range 2 {
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case job := <-jobs:
					if err := n.deliver(ctx, job); err != nil && !errors.Is(err, pgx.ErrNoRows) {
						// Transport errors can include recipients, credentials and message content.
						slog.Warn("blocked notice delivery failed", "item_id", util.UUIDToString(job.ID))
					}
				}
			}
		}()
	}
	if n.welink != nil {
		// The WeLink blocked_task channel is policy-driven: it follows the
		// issue's status transition directly instead of the inbox fanout, so
		// the member who moved the issue to blocked (or anyone not subscribed
		// to it) still gets the WeLink card when the policy names them.
		welinkJobs := subscribeWelinkBlockedIssues(bus)
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case job := <-welinkJobs:
					n.queueWelinkIssue(ctx, job)
				}
			}
		}()
	}
}

// welinkBlockedEvent is one issue transition into blocked, queued for the
// WeLink blocked_task channel.
type welinkBlockedEvent struct {
	workspaceID pgtype.UUID
	issueID     pgtype.UUID
}

// subscribeWelinkBlockedIssues watches issue:updated for a status transition
// into blocked. The inbox item is not needed: only the issue identity travels
// through the channel and the worker re-checks the issue and the policy.
func subscribeWelinkBlockedIssues(bus *events.Bus) <-chan welinkBlockedEvent {
	jobs := make(chan welinkBlockedEvent, 256)
	bus.Subscribe(protocol.EventIssueUpdated, func(e events.Event) {
		payload, _ := e.Payload.(map[string]any)
		if changed, _ := payload["status_changed"].(bool); !changed {
			return
		}
		issue, ok := payload["issue"].(handler.IssueResponse)
		if !ok || issue.Status != issuestatus.Blocked {
			return
		}
		prev, _ := payload["prev_status"].(string)
		if prev == "" || prev == issuestatus.Blocked {
			return
		}
		ws, err := util.ParseUUID(e.WorkspaceID)
		if err != nil {
			return
		}
		issueID, err := util.ParseUUID(issue.ID)
		if err != nil {
			return
		}
		select {
		case jobs <- welinkBlockedEvent{workspaceID: ws, issueID: issueID}:
		default:
			slog.Warn("weLink blocked issue queue full", "issue_id", issue.ID)
		}
	})
	return jobs
}

func enteredBlocked(raw []byte) bool {
	var change struct{ From, To string }
	return json.Unmarshal(raw, &change) == nil && change.From != "" &&
		change.From != issuestatus.Blocked && change.To == issuestatus.Blocked
}

// The inbox is authoritative for subscriptions, actor exclusions and snoozes.
// Queue only IDs. A slow provider must never block the synchronous event bus.
func subscribeBlockedNotices(bus *events.Bus) <-chan db.GetInboxItemInWorkspaceParams {
	jobs := make(chan db.GetInboxItemInWorkspaceParams, 256)
	var mu sync.Mutex
	var recent [512]pgtype.UUID
	next := 0
	bus.Subscribe(protocol.EventInboxNew, func(e events.Event) {
		payload, _ := e.Payload.(map[string]any)
		item, _ := payload["item"].(map[string]any)
		if item["recipient_type"] != "member" {
			return
		}
		details, _ := item["details"].(json.RawMessage)
		if item["type"] != "repository_changed" && (item["type"] != "status_changed" || !enteredBlocked(details)) {
			return
		}
		id, _ := item["id"].(string)
		itemID, err := util.ParseUUID(id)
		if err != nil {
			return
		}
		ws, err := util.ParseUUID(e.WorkspaceID)
		if err != nil {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if slices.Contains(recent[:], itemID) {
			return
		}
		select {
		case jobs <- db.GetInboxItemInWorkspaceParams{ID: itemID, WorkspaceID: ws}:
			recent[next] = itemID
			next = (next + 1) % len(recent)
		default:
			slog.Warn("blocked notice queue full", "item_id", id)
		}
	})
	return jobs
}

const (
	noticeAttempts = 2
	// Two workers serve every notice, so a slow first attempt is not repeated.
	noticeRetryWindow = 15 * time.Second
)

// deliver retries a failed channel once, and never one that succeeded. Feishu
// deduplicates on the inbox item id. Email has no such key, so it is retried
// only when the message cannot have reached the server.
func (n blockedNotifier) deliver(ctx context.Context, job db.GetInboxItemInWorkspaceParams) error {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	n.queueWelink(ctx, job)
	started := time.Now()
	email, lark := true, true
	var failed noticeErrors
	for attempt := 1; ; attempt++ {
		sent, err := n.attempt(ctx, job, email, lark)
		if err != nil {
			return err
		}
		if email {
			failed.email = sent.email
		}
		if lark {
			failed.lark = sent.lark
		}
		email = email && service.EmailNeverConnected(failed.email)
		lark = lark && failed.lark != nil
		if !email && !lark || attempt == noticeAttempts || time.Since(started) > noticeRetryWindow {
			return errors.Join(failed.lark, failed.email)
		}
		select {
		case <-ctx.Done():
			return errors.Join(failed.lark, failed.email)
		case <-time.After(n.retryDelay):
		}
	}
}

type noticeErrors struct{ email, lark error }

// queueWelink is the WeLink third channel behind email and Lark (VTX-409
// A-2): it writes the workspace's blocked_task queue rows (one per policy
// recipient that can see the issue). It does not depend on the recipient's
// email/Lark preferences — the policy names the recipients. The several inbox
// items of one blocked transition are deduped by EnqueueBlockedTask.
func (n blockedNotifier) queueWelink(ctx context.Context, job db.GetInboxItemInWorkspaceParams) {
	if n.welink == nil {
		return
	}
	item, err := n.q.GetInboxItemInWorkspace(ctx, job)
	if err != nil || item.Type != "status_changed" || item.RecipientType != "member" || !item.IssueID.Valid || !enteredBlocked(item.Details) {
		return
	}
	issue, err := n.q.GetIssueInWorkspaceWithoutDescription(ctx, db.GetIssueInWorkspaceWithoutDescriptionParams{WorkspaceID: item.WorkspaceID, ID: item.IssueID})
	if err != nil || issue.Status != issuestatus.Blocked {
		return
	}
	n.enqueueWelinkBlocked(ctx, item.WorkspaceID, issue)
}

// queueWelinkIssue handles the policy-driven path: an issue moved into blocked
// is offered to the workspace's blocked_task policy recipients whether or not
// an inbox item was created for them.
func (n blockedNotifier) queueWelinkIssue(ctx context.Context, job welinkBlockedEvent) {
	if n.welink == nil {
		return
	}
	issue, err := n.q.GetIssueInWorkspaceWithoutDescription(ctx, db.GetIssueInWorkspaceWithoutDescriptionParams{WorkspaceID: job.workspaceID, ID: job.issueID})
	if err != nil || issue.Status != issuestatus.Blocked {
		return
	}
	n.enqueueWelinkBlocked(ctx, job.workspaceID, issue)
}

func (n blockedNotifier) enqueueWelinkBlocked(ctx context.Context, ws pgtype.UUID, issue db.GetIssueInWorkspaceWithoutDescriptionRow) {
	workspace, err := n.q.GetWorkspace(ctx, ws)
	if err != nil {
		return
	}
	identifier := service.IssueIdentifier(handler.IssuePrefixForWorkspace(workspace), issue.Number)
	link := ""
	if base, err := url.Parse(n.appURL); err == nil && base.Scheme == "https" && base.Hostname() != "" && base.User == nil && base.RawQuery == "" && base.Fragment == "" {
		link = channel.IssueWebLink(n.appURL, workspace.Slug, identifier)
	}
	projectID := issue.ProjectID
	allow := func(ctx context.Context, userID string) (bool, error) {
		uid, err := util.ParseUUID(userID)
		if err != nil {
			return false, nil
		}
		member, err := n.q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{WorkspaceID: ws, UserID: uid})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			return false, err
		}
		hidden, err := projectaccess.ForMember(ctx, n.q, member)
		if err != nil {
			return false, err
		}
		return hidden.CanSeeProject(projectID), nil
	}
	if err := n.welink(ctx, welinkBlockedJob{
		workspaceID:   util.UUIDToString(ws),
		workspaceName: workspace.Name,
		issueID:       util.UUIDToString(issue.ID),
		identifier:    identifier,
		title:         issue.Title,
		link:          link,
		allow:         allow,
	}); err != nil {
		slog.Warn("blocked notice WeLink enqueue failed", "issue_id", util.UUIDToString(issue.ID), "error", err)
	}
}

// attempt sends to the wanted channels the recipient still allows. Every check
// runs again each time, since preferences and access can change in between. The
// error covers the checks; a failed send is reported per channel.
func (n blockedNotifier) attempt(ctx context.Context, job db.GetInboxItemInWorkspaceParams, wantEmail, wantLark bool) (sent noticeErrors, err error) {
	item, err := n.q.GetInboxItemInWorkspace(ctx, job)
	repository := item.Type == "repository_changed"
	if err != nil || (!repository && (item.Type != "status_changed" || !enteredBlocked(item.Details))) || item.RecipientType != "member" ||
		!item.IssueID.Valid || item.Archived || item.SnoozedUntil.Valid ||
		(item.ActorType.String == "member" && item.ActorID == item.RecipientID) {
		return sent, err
	}
	ws, uid := item.WorkspaceID, item.RecipientID
	userID := util.UUIDToString(uid)
	prefs := inbox.LoadPreferences(ctx, n.q, ws, []pgtype.UUID{uid})[userID]
	email := n.email != nil && prefs[inbox.BlockedEmailPref] == "all"
	lark := n.lark != nil && prefs[inbox.BlockedLarkPref] == "all"
	if repository {
		var details struct {
			ID     string `json:"repository_id"`
			Branch string `json:"branch"`
		}
		if json.Unmarshal(item.Details, &details) != nil || details.ID == "" || inbox.Muted(prefs, item.Type) {
			return sent, nil
		}
		channels, err := n.q.GetRepositoryWatchChannels(ctx, db.GetRepositoryWatchChannelsParams{WorkspaceID: ws, RepositoryID: details.ID, UserID: uid})
		if err != nil {
			return sent, err
		}
		if channels.UpdatedAt.Time.After(item.CreatedAt.Time) || !slices.Contains(channels.Branches, "*") && !slices.Contains(channels.Branches, details.Branch) {
			return sent, nil
		}
		email = n.email != nil && channels.Email
		lark = n.lark != nil && channels.Lark
	}
	email, lark = email && wantEmail, lark && wantLark
	if (!email && !lark) || !repository && prefs[inbox.GroupStatusChanges] != "all" {
		return sent, nil
	}
	// Membership, visibility and status can all change while the job waits.
	member, err := n.q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{WorkspaceID: ws, UserID: uid})
	if err != nil {
		return sent, err
	}
	issue, err := n.q.GetIssueInWorkspaceWithoutDescription(ctx, db.GetIssueInWorkspaceWithoutDescriptionParams{WorkspaceID: ws, ID: item.IssueID})
	if err != nil || !repository && issue.Status != issuestatus.Blocked {
		return sent, err
	}
	hidden, err := projectaccess.ForMember(ctx, n.q, member)
	if err != nil || !hidden.CanSeeProject(issue.ProjectID) {
		return sent, err
	}
	optedOut, err := n.q.HasAncestorOptOut(ctx, db.HasAncestorOptOutParams{ID: issue.ID, UserType: "member", UserID: uid})
	if err != nil || optedOut {
		return sent, err
	}
	user, err := n.q.GetUser(ctx, uid)
	if err != nil || user.Kind != "human" || user.DeletedAt.Valid || auth.IsTemporarilyDisabledUser(userID, user.Email) {
		return sent, err
	}
	workspace, err := n.q.GetWorkspace(ctx, ws)
	if err != nil {
		return sent, err
	}
	notice := service.BlockedIssueNotice{
		RepositoryChange: repository,
		Identifier:       service.IssueIdentifier(handler.IssuePrefixForWorkspace(workspace), issue.Number),
		Title:            issue.Title, Language: user.Language.String,
	}
	if repository {
		notice.Title = item.Body.String + " · " + issue.Title
	}
	if base, err := url.Parse(n.appURL); err == nil && base.Scheme == "https" && base.Hostname() != "" && base.User == nil && base.RawQuery == "" && base.Fragment == "" {
		notice.Link = channel.IssueWebLink(n.appURL, workspace.Slug, notice.Identifier)
	}
	if lark {
		dmCtx, cancelDM := context.WithTimeout(ctx, 10*time.Second)
		sent.lark = n.lark(dmCtx, ws, uid, notice.Text(), util.UUIDToString(item.ID))
		cancelDM()
	}
	if email {
		sent.email = n.email(ctx, user.Email, notice)
	}
	return sent, nil
}
