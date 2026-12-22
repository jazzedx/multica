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
}

func startBlockedNotices(ctx context.Context, bus *events.Bus, q *db.Queries, h *handler.Handler) {
	n := blockedNotifier{q: q, appURL: appURLFromEnv()}
	if h.EmailService != nil {
		n.email = h.EmailService.SendBlockedIssueNotice
	}
	if h.LarkInstallations != nil && h.LarkAPIClient != nil {
		n.lark = func(ctx context.Context, ws, user pgtype.UUID, text, id string) error {
			return h.LarkInstallations.SendMemberNotice(ctx, h.LarkAPIClient, ws, user, text, id)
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

func (n blockedNotifier) deliver(ctx context.Context, job db.GetInboxItemInWorkspaceParams) error {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	item, err := n.q.GetInboxItemInWorkspace(ctx, job)
	repository := item.Type == "repository_changed"
	if err != nil || (!repository && (item.Type != "status_changed" || !enteredBlocked(item.Details))) || item.RecipientType != "member" ||
		!item.IssueID.Valid || item.Archived || item.SnoozedUntil.Valid ||
		(item.ActorType.String == "member" && item.ActorID == item.RecipientID) {
		return err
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
			return nil
		}
		channels, err := n.q.GetRepositoryWatchChannels(ctx, db.GetRepositoryWatchChannelsParams{WorkspaceID: ws, RepositoryID: details.ID, UserID: uid})
		if err != nil {
			return err
		}
		if channels.UpdatedAt.Time.After(item.CreatedAt.Time) || !slices.Contains(channels.Branches, "*") && !slices.Contains(channels.Branches, details.Branch) {
			return nil
		}
		email = n.email != nil && channels.Email
		lark = n.lark != nil && channels.Lark
	}
	if (!email && !lark) || !repository && prefs[inbox.GroupStatusChanges] != "all" {
		return nil
	}
	// Membership, visibility and status can all change while the job waits.
	member, err := n.q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{WorkspaceID: ws, UserID: uid})
	if err != nil {
		return err
	}
	issue, err := n.q.GetIssueInWorkspaceWithoutDescription(ctx, db.GetIssueInWorkspaceWithoutDescriptionParams{WorkspaceID: ws, ID: item.IssueID})
	if err != nil || !repository && issue.Status != issuestatus.Blocked {
		return err
	}
	hidden, err := projectaccess.ForMember(ctx, n.q, member)
	if err != nil || !hidden.CanSeeProject(issue.ProjectID) {
		return err
	}
	optedOut, err := n.q.HasAncestorOptOut(ctx, db.HasAncestorOptOutParams{ID: issue.ID, UserType: "member", UserID: uid})
	if err != nil || optedOut {
		return err
	}
	user, err := n.q.GetUser(ctx, uid)
	if err != nil || user.Kind != "human" || user.DeletedAt.Valid || auth.IsTemporarilyDisabledUser(userID, user.Email) {
		return err
	}
	workspace, err := n.q.GetWorkspace(ctx, ws)
	if err != nil {
		return err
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
	var larkErr, emailErr error
	if lark {
		dmCtx, cancelDM := context.WithTimeout(ctx, 10*time.Second)
		larkErr = n.lark(dmCtx, ws, uid, notice.Text(), util.UUIDToString(item.ID))
		cancelDM()
	}
	if email {
		emailErr = n.email(ctx, user.Email, notice)
	}
	return errors.Join(larkErr, emailErr)
}
