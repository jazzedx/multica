package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
	check := func(wantEmails, wantDMs int) {
		t.Helper()
		emails, dms = 0, 0
		err := n.deliver(t.Context(), job)
		if emails != wantEmails || dms != wantDMs || (wantDMs > 0 && !errors.Is(err, dmFailure)) {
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
