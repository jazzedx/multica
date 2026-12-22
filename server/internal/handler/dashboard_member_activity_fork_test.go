package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// memberActivityFixture is a workspace of its own, so totals are exact.
type memberActivityFixture struct {
	*testutil.Fixture
	workspaceID          string
	owner, admin, member string
	agentID, runtimeID   string
	now                  time.Time
}

func newMemberActivityFixture(t *testing.T, slug string) memberActivityFixture {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	ws := dbfx.Workspace(t, "Member activity "+slug, "member-activity-"+slug)
	user := func(name, role string) string {
		id := dbfx.User(t, name, slug+"-"+role+"@member-activity.test")
		dbfx.Member(t, ws, id, role)
		return id
	}
	f := memberActivityFixture{workspaceID: ws, owner: user("Olive Owner", "owner"), admin: user("Adam Admin", "admin"), member: user("Mia Member", "member")}
	f.Fixture = testutil.New(testPool, ws, f.owner)
	f.runtimeID = f.Runtime(t, "activity runtime")
	f.agentID = f.Agent(t, "Activity agent", f.runtimeID)
	// 04:00 UTC is noon in Shanghai: both zones read 18 March.
	f.now = pinDayWindowClock(t, time.Date(2026, 3, 18, 4, 0, 0, 0, time.UTC))
	return f
}

func (f memberActivityFixture) request(t *testing.T, userID, query string) *httptest.ResponseRecorder {
	t.Helper()
	req := newRequestAs(userID, http.MethodGet, "/api/dashboard/member-activity?"+query, nil)
	req.Header.Set("X-Workspace-ID", f.workspaceID)
	w := httptest.NewRecorder()
	testHandler.GetDashboardMemberActivity(w, req)
	return w
}

func (f memberActivityFixture) get(t *testing.T, userID, query string) MemberActivityResponse {
	t.Helper()
	w := f.request(t, userID, query)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	var resp MemberActivityResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	return resp
}

func (f memberActivityFixture) message(t *testing.T, sessionID string, over testutil.Cols) {
	t.Helper()
	cols := testutil.Cols{"chat_session_id": sessionID, "role": "user", "content": "hi", "created_at": f.now.Add(-time.Hour)}
	for k, v := range over {
		cols[k] = v
	}
	f.Insert(t, "chat_message", cols)
}

func (f memberActivityFixture) session(t *testing.T, creator string, over testutil.Cols) string {
	t.Helper()
	cols := testutil.Cols{"creator_id": creator, "created_at": f.now.Add(-time.Hour)}
	for k, v := range over {
		cols[k] = v
	}
	return f.ChatSession(t, f.agentID, cols)
}

func (f memberActivityFixture) bindChannel(t *testing.T, sessionID, chatType string) {
	t.Helper()
	f.Insert(t, "channel_chat_session_binding", testutil.Cols{
		"chat_session_id": sessionID, "installation_id": testutil.Raw("gen_random_uuid()"),
		"channel_type": "feishu", "channel_chat_id": sessionID, "chat_type": chatType,
	})
}

func wantCount(t *testing.T, name string, got *int64, want int64) {
	t.Helper()
	if got == nil {
		t.Errorf("%s is unavailable, want %d", name, want)
	} else if *got != want {
		t.Errorf("%s = %d, want %d", name, *got, want)
	}
}

func activityOf(t *testing.T, resp MemberActivityResponse, userID string) MemberActivityPerson {
	t.Helper()
	for _, p := range resp.Members {
		if p.UserID == userID {
			return p
		}
	}
	t.Fatalf("user %s is not in the member table", userID)
	return MemberActivityPerson{}
}

func TestMemberActivityIsForOwnersAndAdmins(t *testing.T) {
	f := newMemberActivityFixture(t, "access")
	guest := dbfx.User(t, "Gus Guest", "access-guest@member-activity.test")
	dbfx.Member(t, f.workspaceID, guest, "guest")
	outsider := dbfx.User(t, "Otto Outsider", "access-outsider@member-activity.test")
	for name, tc := range map[string]struct {
		user string
		want int
	}{
		"owner": {f.owner, http.StatusOK}, "admin": {f.admin, http.StatusOK},
		"member": {f.member, http.StatusForbidden}, "guest": {guest, http.StatusForbidden},
		"outsider": {outsider, http.StatusNotFound},
	} {
		if w := f.request(t, tc.user, "days=7&tz=UTC"); w.Code != tc.want {
			t.Errorf("%s: status = %d, want %d: %s", name, w.Code, tc.want, w.Body.String())
		}
	}
}

func TestMemberActivityPeriod(t *testing.T) {
	f := newMemberActivityFixture(t, "period")
	for _, days := range []string{"0", "91", "365", "week"} {
		if w := f.request(t, f.owner, "tz=UTC&days="+days); w.Code != http.StatusBadRequest {
			t.Errorf("days=%s: status = %d, want 400", days, w.Code)
		}
	}
	resp := f.get(t, f.owner, "tz=UTC")
	if resp.Days != 30 || len(resp.Daily) != 30 || resp.From != "2026-02-17" || resp.To != "2026-03-18" {
		t.Errorf("default period = %d days, %d buckets, %s to %s", resp.Days, len(resp.Daily), resp.From, resp.To)
	}
	// A quiet workspace reads zero: the measures were read and found nothing.
	wantCount(t, "active members", resp.Totals.ActiveMembers, 0)
	wantCount(t, "messages sent", resp.Totals.MessagesSent, 0)
	wantCount(t, "group channel messages", resp.Totals.GroupChannelMessages, 0)
	if resp.Totals.Members != 3 || len(resp.Members) != 3 {
		t.Errorf("roster = %d, rows = %d, want 3", resp.Totals.Members, len(resp.Members))
	}
}

func TestMemberActivityCountsWhatItsDefinitionsSay(t *testing.T) {
	f := newMemberActivityFixture(t, "measures")
	recent := testutil.Cols{"created_at": f.now.Add(-time.Hour)}

	// The member's chat: two messages of their own, and rows that are not.
	chat := f.session(t, f.member, nil)
	f.message(t, chat, nil)
	f.message(t, chat, testutil.Cols{"created_at": f.now.AddDate(0, 0, -2)})
	f.message(t, chat, testutil.Cols{"role": "assistant"})
	f.message(t, chat, testutil.Cols{"message_kind": "wakeup"})
	f.message(t, chat, testutil.Cols{"message_kind": "onboarding_kickoff"})
	f.message(t, chat, testutil.Cols{"message_kind": "channel_command"})
	agentTurn := f.Task(t, f.agentID, testutil.Cols{"runtime_id": f.runtimeID, "chat_session_id": chat, "context": `{"chat_input_actor_type":"agent"}`})
	f.message(t, chat, testutil.Cols{"task_id": agentTurn})
	ownTurn := f.Task(t, f.agentID, testutil.Cols{"runtime_id": f.runtimeID, "chat_session_id": chat, "context": `{"chat_input_actor_type":"member"}`})
	f.message(t, chat, testutil.Cols{"task_id": ownTurn})

	// A chat nobody wrote in, and one that holds only the onboarding kickoff.
	f.session(t, f.member, nil)
	f.message(t, f.session(t, f.member, nil), testutil.Cols{"message_kind": "onboarding_kickoff"})

	// A direct channel chat is its creator's; a group's sender is unknown.
	direct := f.session(t, f.member, nil)
	f.bindChannel(t, direct, "p2p")
	f.message(t, direct, testutil.Cols{"channel_ingested": true})
	group := f.session(t, f.owner, nil)
	f.bindChannel(t, group, "group")
	f.message(t, group, testutil.Cols{"channel_ingested": true})
	f.message(t, group, testutil.Cols{"channel_ingested": true})
	// The channel was disconnected: whose message it was is no longer known.
	f.message(t, f.session(t, f.owner, nil), testutil.Cols{"channel_ingested": true})

	issue := f.Issue(t, "by the member", recent, testutil.Cols{"creator_id": f.member})
	f.Issue(t, "by an agent", recent, testutil.Cols{"creator_type": "agent", "creator_id": f.agentID})
	f.Issue(t, "before the period", testutil.Cols{"creator_id": f.member, "created_at": f.now.AddDate(0, 0, -40)})
	f.Comment(t, issue, "by the admin", recent, testutil.Cols{"author_id": f.admin})
	f.Comment(t, issue, "deleted", recent, testutil.Cols{"author_id": f.admin, "deleted_at": f.now})
	f.Comment(t, issue, "by an agent", recent, testutil.Cols{"author_type": "agent", "author_id": f.agentID})

	// The workspace service account and former members are not in the roster.
	service := dbfx.User(t, "Service", "measures-service@member-activity.test", testutil.Cols{"kind": "service"})
	dbfx.Member(t, f.workspaceID, service, "member")
	former := dbfx.User(t, "Former", "measures-former@member-activity.test")
	f.Comment(t, issue, "by the service account", recent, testutil.Cols{"author_id": service})
	f.Issue(t, "by a former member", recent, testutil.Cols{"creator_id": former})

	resp := f.get(t, f.owner, "days=7&tz=UTC")
	wantCount(t, "chats started", resp.Totals.ChatsStarted, 2)
	wantCount(t, "messages sent", resp.Totals.MessagesSent, 4)
	wantCount(t, "issues created", resp.Totals.IssuesCreated, 1)
	wantCount(t, "comments", resp.Totals.Comments, 1)
	wantCount(t, "group channel messages", resp.Totals.GroupChannelMessages, 3)
	// The member chatted and created an issue, and still counts once.
	wantCount(t, "active members", resp.Totals.ActiveMembers, 2)
	if resp.Totals.Members != 3 {
		t.Errorf("roster = %d, want 3", resp.Totals.Members)
	}

	mia := activityOf(t, resp, f.member)
	wantCount(t, "member chats", mia.ChatsStarted, 2)
	wantCount(t, "member messages", mia.MessagesSent, 4)
	wantCount(t, "member issues", mia.IssuesCreated, 1)
	wantCount(t, "member comments", mia.Comments, 0)
	if mia.LastActiveOn == nil || *mia.LastActiveOn != "2026-03-18" {
		t.Errorf("member last active = %v, want 2026-03-18", mia.LastActiveOn)
	}
	olive := activityOf(t, resp, f.owner)
	wantCount(t, "owner chats", olive.ChatsStarted, 0)
	wantCount(t, "owner messages", olive.MessagesSent, 0)
	if olive.LastActiveOn != nil {
		t.Errorf("owner last active = %s, want none", *olive.LastActiveOn)
	}

	wantCount(t, "active today", resp.Daily[6].ActiveMembers, 2)
	wantCount(t, "active yesterday", resp.Daily[5].ActiveMembers, 0)
	wantCount(t, "active two days ago", resp.Daily[4].ActiveMembers, 1)
}

func TestMemberActivityCutsDaysInTheViewersTimeZone(t *testing.T) {
	f := newMemberActivityFixture(t, "timezone")
	// 16:30 UTC on the 17th is half past midnight on the 18th in Shanghai.
	f.Issue(t, "around midnight", testutil.Cols{"creator_id": f.member, "created_at": time.Date(2026, 3, 17, 16, 30, 0, 0, time.UTC)})
	for tz, want := range map[string]string{"UTC": "2026-03-17", "Asia/Shanghai": "2026-03-18"} {
		resp := f.get(t, f.owner, "days=7&tz="+url.QueryEscape(tz))
		if got := activityOf(t, resp, f.member).LastActiveOn; got == nil || *got != want {
			t.Errorf("%s: last active = %v, want %s", tz, got, want)
		}
		for _, day := range resp.Daily {
			active := int64(0)
			if day.Date == want {
				active = 1
			}
			wantCount(t, tz+" "+day.Date, day.ActiveMembers, active)
		}
	}
	// A one-day period starts at the viewer's midnight.
	wantCount(t, "today in UTC", f.get(t, f.owner, "days=1&tz=UTC").Totals.IssuesCreated, 0)
	wantCount(t, "today in Shanghai", f.get(t, f.owner, "days=1&tz=Asia%2FShanghai").Totals.IssuesCreated, 1)
}

func TestMemberActivityLeavesOutOtherWorkspacesAndPrivateProjects(t *testing.T) {
	f := newMemberActivityFixture(t, "scope")
	recent := f.now.Add(-time.Hour)

	// The same person, active in another workspace only.
	other := dbfx.Workspace(t, "Member activity elsewhere", "member-activity-elsewhere")
	dbfx.Member(t, other, f.member, "member")
	elsewhere := testutil.New(testPool, other, f.member)
	agent := elsewhere.Agent(t, "Elsewhere agent", elsewhere.Runtime(t, "elsewhere runtime"))
	issue := elsewhere.Issue(t, "elsewhere", testutil.Cols{"created_at": recent})
	elsewhere.Comment(t, issue, "elsewhere", testutil.Cols{"created_at": recent})
	f.message(t, elsewhere.ChatSession(t, agent, testutil.Cols{"created_at": recent}), nil)

	resp := f.get(t, f.owner, "days=7&tz=UTC")
	wantCount(t, "active members", resp.Totals.ActiveMembers, 0)
	wantCount(t, "chats started", resp.Totals.ChatsStarted, 0)
	wantCount(t, "messages sent", resp.Totals.MessagesSent, 0)
	wantCount(t, "issues created", resp.Totals.IssuesCreated, 0)
	wantCount(t, "comments", resp.Totals.Comments, 0)

	// A private project the admin belongs to and the owner does not.
	project := f.Project(t, "secret", testutil.Cols{"visibility": "private"})
	f.InsertNoID(t, "project_member", testutil.Cols{"project_id": project, "user_id": f.admin, "workspace_id": f.workspaceID},
		"project_id = $1 AND user_id = $2", project, f.admin)
	private := f.Issue(t, "secret", testutil.Cols{"creator_id": f.member, "project_id": project, "created_at": recent})
	f.Comment(t, private, "secret", testutil.Cols{"author_id": f.member, "created_at": recent})
	f.message(t, f.session(t, f.member, testutil.Cols{"project_id": project}), nil)
	for user, want := range map[string]int64{f.owner: 0, f.admin: 1} {
		totals := f.get(t, user, "days=7&tz=UTC").Totals
		wantCount(t, "private issues", totals.IssuesCreated, want)
		wantCount(t, "private comments", totals.Comments, want)
		wantCount(t, "private chats", totals.ChatsStarted, want)
		wantCount(t, "private messages", totals.MessagesSent, want)
	}
}

func TestMemberActivityReportsAFailedMeasureAsUnavailable(t *testing.T) {
	user := parseUUID("11111111-1111-4111-8111-111111111111")
	people := []db.ListMemberActivityPeopleRow{{UserID: user, Name: "Mia"}}
	row := memberActivityCount{userID: uuidToString(user), day: "2026-03-18", total: 2}
	resp := buildMemberActivity(people, []string{"2026-03-17", "2026-03-18"}, memberActivityMeasures{
		messages: memberActivityMeasure{err: errors.New("timed out")},
		issues:   memberActivityMeasure{rows: []memberActivityCount{row}},
	})
	if resp.Totals.MessagesSent != nil || resp.Totals.GroupChannelMessages != nil || resp.Members[0].MessagesSent != nil {
		t.Error("the failed measure must be nil, not a number")
	}
	wantCount(t, "issues created", resp.Totals.IssuesCreated, 2)
	wantCount(t, "comments", resp.Totals.Comments, 0)
	// Someone may have been active only through the missing measure.
	if resp.Totals.ActiveMembers != nil || resp.Daily[1].ActiveMembers != nil || resp.Members[0].LastActiveOn != nil {
		t.Error("active members must be unavailable while a measure is missing")
	}
}

func TestMemberActivityMeasureHasAStatementTimeout(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	_, err := testHandler.readMemberActivity(t.Context(), 20*time.Millisecond,
		func(ctx context.Context, tx pgx.Tx) ([]memberActivityCount, error) {
			_, err := tx.Exec(ctx, "SELECT pg_sleep(30)")
			return nil, err
		})
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "57014" {
		t.Fatalf("err = %v, want the query to be cancelled by the statement timeout", err)
	}
}
