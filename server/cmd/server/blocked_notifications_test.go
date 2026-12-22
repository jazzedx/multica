package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/integrations/lark"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestBlockedNoticeUsesSubscriptionAndCurrentAccess(t *testing.T) {
	fx := workspaceFixture(t)
	const address = "blocked-notice@example.test"
	recipient := fx.User(t, "Recipient", address)
	memberID := fx.Member(t, testWorkspaceID, recipient, "member")
	project := fx.Project(t, "Project")
	issueID := fx.Issue(t, "Build failed", testutil.Cols{"project_id": project, "status": "blocked", "description": "private notes"})
	fx.Cleanup(t, `DELETE FROM inbox_item WHERE issue_id=$1`, issueID)
	addTestSubscriber(t, issueID, "member", recipient, "manual")
	bus := events.New()
	registerNotificationListeners(bus, testPool)
	jobs := subscribeBlockedNotices(bus)
	var saved events.Event
	bus.Subscribe(protocol.EventInboxNew, func(e events.Event) { saved = e })
	publish := func(actor, from, to string) {
		bus.Publish(events.Event{Type: protocol.EventIssueUpdated, WorkspaceID: testWorkspaceID, ActorType: "member", ActorID: actor, Payload: map[string]any{
			"issue":          handler.IssueResponse{ID: issueID, WorkspaceID: testWorkspaceID, Title: "Build failed", Status: to, CreatorType: "member", CreatorID: testUserID},
			"status_changed": true, "prev_status": from,
		}})
	}
	publish(testUserID, "todo", "blocked")
	enableStatusChanges(t, recipient)
	publish(recipient, "todo", "blocked")
	publish(testUserID, "blocked", "done")
	publish(testUserID, "blocked", "blocked")
	if len(jobs) != 0 {
		t.Fatal("queued while muted, for the actor, or without entering blocked")
	}
	publish(testUserID, "in_progress", "blocked")
	bus.Publish(saved)
	if len(jobs) != 1 {
		t.Fatalf("expected one job after replay, got %d", len(jobs))
	}
	job := <-jobs
	var emails, dms int
	dmFailure := errors.New("provider unavailable")
	n := blockedNotifier{
		q: db.New(testPool), appURL: "https://app.example.test",
		email: func(_ context.Context, to string, msg service.BlockedIssueNotice) error {
			emails++
			if to != address || msg.Title != "Build failed" || !strings.HasPrefix(msg.Link, "https://app.example.test/") || !strings.HasSuffix(msg.Link, "/issues/"+msg.Identifier) {
				t.Errorf("wrong recipient or issue: %s %+v", to, msg)
			}
			return nil
		},
		lark: func(_ context.Context, ws, uid pgtype.UUID, text, id string) error {
			dms++
			if util.UUIDToString(ws) != testWorkspaceID || util.UUIDToString(uid) != recipient || id != util.UUIDToString(job.ID) || strings.Contains(text, "private notes") || !strings.Contains(text, "Build failed") {
				t.Error("wrong DM scope or content")
			}
			return dmFailure
		},
	}
	// The DM always fails here, so an allowed one is tried twice.
	check := func(wantEmails, wantDMs int) {
		t.Helper()
		emails, dms = 0, 0
		err := n.deliver(t.Context(), job)
		if emails != wantEmails || dms != wantDMs*noticeAttempts || (wantDMs > 0 && !errors.Is(err, dmFailure)) {
			t.Fatalf("got %d emails, %d DMs, err=%v, want %d emails, %d DMs", emails, dms, err, wantEmails, wantDMs)
		}
	}
	check(0, 0)
	setNotificationPref(t, recipient, inbox.BlockedEmailPref, "all")
	check(1, 0)
	setNotificationPref(t, recipient, inbox.BlockedLarkPref, "all")
	check(1, 1)
	setNotificationPref(t, recipient, inbox.BlockedEmailPref, "muted")
	check(0, 1)
	setNotificationPref(t, recipient, inbox.GroupStatusChanges, "muted")
	check(0, 0)
	enableStatusChanges(t, recipient)
	fx.Exec(t, `UPDATE inbox_item SET archived=true WHERE id=$1`, job.ID)
	check(0, 0)
	fx.Exec(t, `UPDATE inbox_item SET archived=false, snoozed_until=now()+interval '1 day' WHERE id=$1`, job.ID)
	check(0, 0)
	fx.Exec(t, `UPDATE inbox_item SET snoozed_until=NULL WHERE id=$1`, job.ID)
	fx.Exec(t, `UPDATE issue SET status='done' WHERE id=$1`, issueID)
	check(0, 0)
	fx.Exec(t, `UPDATE issue SET status='blocked' WHERE id=$1`, issueID)
	fx.Exec(t, `UPDATE project SET visibility='private' WHERE id=$1`, project)
	check(0, 0)
	fx.Exec(t, `UPDATE issue SET project_id=NULL WHERE id=$1`, issueID)
	check(0, 1)
	if err := n.q.RemoveIssueSubscriber(t.Context(), db.RemoveIssueSubscriberParams{IssueID: util.MustParseUUID(issueID), UserType: "member", UserID: util.MustParseUUID(recipient)}); err != nil {
		t.Fatal(err)
	}
	check(0, 0)
	fx.Exec(t, `UPDATE issue_subscriber SET unsubscribed_at=NULL WHERE issue_id=$1 AND user_id=$2`, issueID, recipient)
	check(0, 1)
	removeNotificationMember(t, recipient, memberID, "leave")
	check(0, 0)
}

func TestBlockedNoticeFeishuOnlyBoundMember(t *testing.T) {
	fx := workspaceFixture(t)
	q := db.New(testPool)
	ctx := t.Context()
	ws := util.MustParseUUID(testWorkspaceID)
	uid := util.MustParseUUID(testUserID)
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	svc, err := lark.NewInstallationService(q, box)
	if err != nil {
		t.Fatal(err)
	}
	agentID := fx.Agent(t, "Notifier", "")
	inst, err := svc.Upsert(ctx, lark.InstallationParams{WorkspaceID: ws, AgentID: util.MustParseUUID(agentID), AppID: "cli_" + agentID, AppSecret: "fixture", BotOpenID: "ou_bot", InstallerUserID: uid})
	if err != nil {
		t.Fatal(err)
	}
	fx.Cleanup(t, `DELETE FROM channel_installation WHERE id=$1`, inst.ID)
	var sends atomic.Int32
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			fmt.Fprint(w, `{"code":0,"tenant_access_token":"local-test","expire":7200}`)
		case "/open-apis/im/v1/messages":
			var body map[string]string
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer local-test" || r.URL.Query().Get("receive_id_type") != "open_id" || body["receive_id"] != "ou_recipient" || body["msg_type"] != "text" || body["content"] != `{"text":"Blocked"}` || body["uuid"] != agentID {
				t.Error("expected an authenticated direct message with the notice id")
			}
			sends.Add(1)
			fmt.Fprint(w, `{"code":0,"data":{"message_id":"om_test"}}`)
		default:
			t.Error("unexpected request path")
			w.WriteHeader(404)
		}
	}))
	defer mock.Close()
	client := lark.NewHTTPAPIClient(lark.HTTPClientConfig{BaseURL: mock.URL})
	send := func(workspace, user pgtype.UUID, want int32) {
		t.Helper()
		if err := svc.SendMemberNotice(ctx, client, workspace, user, "Blocked", agentID); err != nil {
			t.Fatal(err)
		}
		if sends.Load() != want {
			t.Fatalf("got %d deliveries, want %d", sends.Load(), want)
		}
	}
	send(ws, uid, 0)
	_, err = lark.NewChannelStore(q).CreateLarkUserBinding(ctx, lark.CreateUserBindingParams{WorkspaceID: ws, MulticaUserID: uid, InstallationID: inst.ID, ChannelUserID: "ou_recipient"})
	if err != nil {
		t.Fatal(err)
	}
	fx.Cleanup(t, `DELETE FROM channel_user_binding WHERE installation_id=$1`, inst.ID)
	send(uid, ws, 0)
	send(ws, inst.AgentID, 0)
	send(ws, uid, 1)
	if err := svc.Revoke(ctx, inst.ID); err != nil {
		t.Fatal(err)
	}
	send(ws, uid, 1)
}

func TestRepositoryNoticeRechecksPreferencesAndProject(t *testing.T) {
	fx := workspaceFixture(t)
	uid := fx.User(t, "Repository subscriber", "repository-subscriber@example.test")
	mid := fx.Member(t, testWorkspaceID, uid, "member")
	project := fx.Project(t, "Repository notices")
	issue := fx.Issue(t, "Adjust total", testutil.Cols{"project_id": project})
	fx.Cleanup(t, "DELETE FROM inbox_item WHERE issue_id=$1", issue)
	fx.Cleanup(t, "DELETE FROM repository_watch WHERE member_id=$1", mid)
	ws, _ := util.ParseUUID(testWorkspaceID)
	recipient, _ := util.ParseUUID(uid)
	issueID, _ := util.ParseUUID(issue)
	fx.Exec(t, `INSERT INTO repository_watch(workspace_id,repository_id,member_id,preference,email,lark) VALUES($1,'fixture',$2,'on',true,false)`, ws, mid)
	q := db.New(testPool)
	bus := events.New()
	jobs := subscribeBlockedNotices(bus)
	item, ok, err := inbox.Deliver(t.Context(), q, bus, inbox.Notification{Params: db.CreateInboxItemParams{
		ID: dbid.NewV7(), WorkspaceID: ws, RecipientType: "member", RecipientID: recipient, IssueID: issueID, Type: "repository_changed", Severity: "info", Title: "Adjust total", Body: pgtype.Text{Valid: true, String: "demo · main"}, Details: json.RawMessage(`{"repository_id":"fixture","branch":"main"}`),
	}})
	if err != nil || !ok {
		t.Fatal(err)
	}
	var job db.GetInboxItemInWorkspaceParams
	select {
	case job = <-jobs:
	default:
		t.Fatal("missing repository event")
	}
	if job.ID != item.ID {
		t.Fatal("wrong event")
	}
	var emails, dms int
	n := blockedNotifier{q: q, appURL: "https://app.example.test",
		email: func(_ context.Context, to string, msg service.BlockedIssueNotice) error {
			if !msg.RepositoryChange || to != "repository-subscriber@example.test" || !strings.Contains(msg.Title, "demo · main") || !strings.Contains(msg.Link, "/issues/") {
				t.Fatal("missing repository or task")
			}
			emails++
			return nil
		},
		lark: func(_ context.Context, workspace, user pgtype.UUID, text, id string) error {
			if workspace != ws || user != recipient || !strings.Contains(text, "Adjust total") {
				t.Fatal("unexpected DM")
			}
			dms++
			return nil
		}}
	check := func(a, b int) {
		t.Helper()
		emails, dms = 0, 0
		if err := n.deliver(t.Context(), job); err != nil || emails != a || dms != b {
			t.Fatalf("got %d emails and %d messages, want %d and %d, %v", emails, dms, a, b, err)
		}
	}
	check(1, 0)
	fx.Exec(t, "UPDATE repository_watch SET lark=true,email=false WHERE member_id=$1", mid)
	check(0, 1)
	setNotificationPref(t, uid, inbox.GroupAgentActivity, "muted")
	check(0, 0)
	setNotificationPref(t, uid, inbox.GroupAgentActivity, "all")
	fx.Exec(t, "UPDATE project SET visibility='private' WHERE id=$1", project)
	check(0, 0)
}

func TestRepositoryNoticeRetriesOnlyTheFailedChannel(t *testing.T) {
	fx := workspaceFixture(t)
	uid := fx.User(t, "Retry subscriber", "retry-subscriber@example.test")
	mid := fx.Member(t, testWorkspaceID, uid, "member")
	issue := fx.Issue(t, "Retry", nil)
	fx.Cleanup(t, "DELETE FROM inbox_item WHERE issue_id=$1", issue)
	fx.Cleanup(t, "DELETE FROM repository_watch WHERE member_id=$1", mid)
	fx.Exec(t, `INSERT INTO repository_watch(workspace_id,repository_id,member_id,preference,email,lark) VALUES($1,'retry',$2,'on',true,true)`, testWorkspaceID, mid)
	item := fx.Insert(t, "inbox_item", testutil.Cols{"workspace_id": testWorkspaceID, "recipient_type": "member", "recipient_id": uid, "issue_id": issue,
		"type": "repository_changed", "severity": "info", "title": "Retry", "body": "demo · main", "details": `{"repository_id":"retry","branch":"main"}`})
	job := db.GetInboxItemInWorkspaceParams{ID: util.MustParseUUID(item), WorkspaceID: util.MustParseUUID(testWorkspaceID)}
	refused := &net.OpError{Op: "dial", Err: errors.New("connection refused")}
	rejected := errors.New("rejected")
	for _, tc := range []struct {
		name             string
		email, lark      []error // one entry per expected send
		muteAfterAttempt bool
		want             error
	}{
		{name: "both succeed", email: []error{nil}, lark: []error{nil}},
		{name: "Feishu fails once", email: []error{nil}, lark: []error{rejected, nil}},
		{name: "Feishu keeps failing", email: []error{nil}, lark: []error{rejected, rejected}, want: rejected},
		{name: "email never connected", email: []error{refused, nil}, lark: []error{nil}},
		{name: "email may have been accepted", email: []error{rejected}, lark: []error{nil}, want: rejected},
		{name: "Feishu recovers, email stays failed", email: []error{rejected}, lark: []error{errors.New("busy"), nil}, want: rejected},
		{name: "muted between attempts", email: []error{nil}, lark: []error{rejected}, muteAfterAttempt: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setNotificationPref(t, uid, inbox.GroupAgentActivity, "all")
			var emails, dms int
			next := func(results []error, calls *int) error {
				*calls++
				if *calls > len(results) {
					t.Fatalf("unexpected send %d", *calls)
				}
				return results[*calls-1]
			}
			n := blockedNotifier{q: db.New(testPool),
				lark: func(context.Context, pgtype.UUID, pgtype.UUID, string, string) error { return next(tc.lark, &dms) },
				email: func(context.Context, string, service.BlockedIssueNotice) error {
					if tc.muteAfterAttempt {
						setNotificationPref(t, uid, inbox.GroupAgentActivity, "muted")
					}
					return next(tc.email, &emails)
				}}
			err := n.deliver(t.Context(), job)
			if !errors.Is(err, tc.want) || tc.want == nil && err != nil || emails != len(tc.email) || dms != len(tc.lark) {
				t.Fatalf("%d emails, %d messages, err=%v", emails, dms, err)
			}
		})
	}
}
