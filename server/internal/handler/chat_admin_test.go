package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// adminChatFixture builds two members' conversations in the test workspace:
// one owned by the (owner) test user, one owned by a plain member.
type adminChatFixture struct {
	agentID       string
	ownerSession  string
	memberSession string
	memberID      string
}

func newAdminChatFixture(t *testing.T) adminChatFixture {
	t.Helper()

	memberID := dbfx.User(t, "Admin Chat Member", "admin-chat-member@multica.ai")
	dbfx.Member(t, testWorkspaceID, memberID, "member")
	agentID := createHandlerTestAgent(t, "AdminChatHistoryAgent", []byte("[]"))

	ownerSession := dbfx.ChatSession(t, agentID, testutil.Cols{"title": "Owner roadmap sync"})
	memberSession := dbfx.ChatSession(t, agentID, testutil.Cols{
		"title":      "Member billing question",
		"creator_id": memberID,
	})

	insertAdminChatMessage(t, ownerSession, "user", "Let's plan the roadmap for next quarter.")
	insertAdminChatMessage(t, ownerSession, "assistant", "Here is the roadmap draft with three milestones.")
	insertAdminChatMessage(t, memberSession, "user", "How does the invoice export work?")
	insertAdminChatMessage(t, memberSession, "assistant", "Open Billing then choose Export to download the invoice.")

	return adminChatFixture{
		agentID:       agentID,
		ownerSession:  ownerSession,
		memberSession: memberSession,
		memberID:      memberID,
	}
}

func insertAdminChatMessage(t *testing.T, sessionID, role, content string) {
	t.Helper()
	dbfx.Insert(t, "chat_message", testutil.Cols{
		"chat_session_id": sessionID,
		"role":            role,
		"content":         content,
	})
}

func (f adminChatFixture) list(t *testing.T, query url.Values) AdminChatSessionListResponse {
	t.Helper()
	req := newRequest("GET", "/api/chat/admin/sessions?"+query.Encode(), nil)
	req = withChatTestWorkspaceCtx(t, req)
	w := httptest.NewRecorder()
	testHandler.ListAdminChatSessions(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("ListAdminChatSessions: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp AdminChatSessionListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode admin session list: %v", err)
	}
	return resp
}

func (f adminChatFixture) sessionsByID(resp AdminChatSessionListResponse) map[string]AdminChatSessionResponse {
	out := make(map[string]AdminChatSessionResponse, len(resp.Sessions))
	for _, session := range resp.Sessions {
		out[session.ID] = session
	}
	return out
}

// TestListAdminChatSessions_OwnerSeesEveryMember is the core of VTX-94: an
// owner/admin browsing chat history sees conversations they do not own, with
// the creator attached so the reader knows whose chat it is.
func TestListAdminChatSessions_OwnerSeesEveryMember(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := newAdminChatFixture(t)

	hidden := dbfx.ChatSession(t, f.agentID, testutil.Cols{"creator_id": f.memberID, "is_project_channel": true})
	insertAdminChatMessage(t, hidden, "user", "invoice in a retired channel")
	resp := f.list(t, url.Values{"q": {"invoice"}})
	byID := f.sessionsByID(resp)
	if _, listed := byID[hidden]; listed {
		t.Fatal("a retired group discussion appeared in personal chat search")
	}
	session, ok := byID[f.memberSession]
	if !ok {
		t.Fatalf("admin list must include the plain member's session, got %d rows", len(resp.Sessions))
	}
	if session.CreatorID != f.memberID {
		t.Fatalf("expected creator %s, got %s", f.memberID, session.CreatorID)
	}
	if session.CreatorName != "Admin Chat Member" {
		t.Fatalf("expected the creator's name on the row, got %q", session.CreatorName)
	}
	if session.MessageCount != 2 {
		t.Fatalf("expected 2 visible messages, got %d", session.MessageCount)
	}
	if session.MatchSnippet == nil {
		t.Fatal("a keyword hit inside a message must carry the matching snippet")
	}
	if resp.Total < 1 {
		t.Fatalf("expected the filtered total to be reported, got %d", resp.Total)
	}
}

// TestListAdminChatSessions_UserFilter covers the three user scopes the filter
// offers: everyone, only me, one named member.
func TestListAdminChatSessions_UserFilter(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := newAdminChatFixture(t)

	all := f.sessionsByID(f.list(t, url.Values{}))
	if _, ok := all[f.ownerSession]; !ok {
		t.Fatal("the unfiltered list must include the caller's own session")
	}
	if _, ok := all[f.memberSession]; !ok {
		t.Fatal("the unfiltered list must include other members' sessions")
	}

	mine := f.sessionsByID(f.list(t, url.Values{"user": {"me"}}))
	if _, ok := mine[f.ownerSession]; !ok {
		t.Fatal("user=me must include the caller's own session")
	}
	if _, ok := mine[f.memberSession]; ok {
		t.Fatal("user=me must exclude another member's session")
	}

	theirs := f.sessionsByID(f.list(t, url.Values{"user": {f.memberID}}))
	if _, ok := theirs[f.memberSession]; !ok {
		t.Fatal("user=<uuid> must include the named member's session")
	}
	if _, ok := theirs[f.ownerSession]; ok {
		t.Fatal("user=<uuid> must exclude other members' sessions")
	}
}

// TestListAdminChatSessions_KeywordMatchesTitleAndContent checks both halves
// of the search contract: the session title and the message bodies.
func TestListAdminChatSessions_KeywordMatchesTitleAndContent(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := newAdminChatFixture(t)

	byTitle := f.sessionsByID(f.list(t, url.Values{"q": {"billing question"}}))
	if _, ok := byTitle[f.memberSession]; !ok {
		t.Fatal("a title match must surface the session")
	}

	byContent := f.sessionsByID(f.list(t, url.Values{"q": {"roadmap draft"}}))
	if _, ok := byContent[f.ownerSession]; !ok {
		t.Fatal("a message-content match must surface the session")
	}
	if _, ok := byContent[f.memberSession]; ok {
		t.Fatal("a non-matching session must not be listed")
	}

	none := f.list(t, url.Values{"q": {"no-such-phrase-anywhere"}})
	if len(none.Sessions) != 0 {
		t.Fatalf("expected no rows for an unmatched keyword, got %d", len(none.Sessions))
	}

	// A literal percent sign is not a wildcard.
	if hit := f.list(t, url.Values{"q": {"%"}}); len(hit.Sessions) != 0 {
		t.Fatalf("a %% keyword must be literal, got %d rows", len(hit.Sessions))
	}
}

// TestListAdminChatSessions_TimeRangeFiltersByActivity pins the window to the
// conversation's activity: an old session with a new message belongs to the
// window that contains the message.
func TestListAdminChatSessions_TimeRangeFiltersByActivity(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := newAdminChatFixture(t)

	// Push both sessions and their messages well into the past.
	dbfx.Exec(t, `UPDATE chat_session SET created_at = now() - interval '30 days', updated_at = now() - interval '30 days' WHERE workspace_id = $1 AND id = $2`, testWorkspaceID, f.memberSession)
	dbfx.Exec(t, `UPDATE chat_message SET created_at = now() - interval '30 days' WHERE chat_session_id = $1`, f.memberSession)
	dbfx.Exec(t, `UPDATE chat_message SET created_at = now() - interval '29 days' WHERE chat_session_id = $1`, f.ownerSession)

	recent := f.sessionsByID(f.list(t, url.Values{
		"from": {"2000-01-01"},
		"to":   {"2000-01-02"},
	}))
	if _, ok := recent[f.memberSession]; ok {
		t.Fatal("a session last active 30 days ago must fall outside a 2000 window")
	}

	old := f.sessionsByID(f.list(t, url.Values{
		"from": {"1999-12-31"},
		"to":   {"2000-01-01T00:00:00Z"},
	}))
	if len(old) != 0 {
		t.Fatalf("expected no rows before 2000, got %d", len(old))
	}

	// A window around the owner session's last message includes it, though
	// the session row itself was created today.
	now := time.Now().UTC()
	around29 := f.sessionsByID(f.list(t, url.Values{
		"from": {now.Add(-29*24*time.Hour - time.Hour).Format(time.RFC3339)},
		"to":   {now.Add(-29*24*time.Hour + time.Hour).Format(time.RFC3339)},
	}))
	if _, ok := around29[f.ownerSession]; !ok {
		t.Fatal("a window around the last message must include the session")
	}
	if _, ok := around29[f.memberSession]; ok {
		t.Fatal("a session last active 30 days ago must fall outside a 29-day window")
	}

	// An old thread answered today is today's activity, not its creation day's.
	insertAdminChatMessage(t, f.memberSession, "user", "Following up on the invoice export.")
	today := f.sessionsByID(f.list(t, url.Values{
		"from": {now.Add(-time.Hour).Format(time.RFC3339)},
		"to":   {now.Add(time.Hour).Format(time.RFC3339)},
	}))
	if _, ok := today[f.memberSession]; !ok {
		t.Fatal("a session created 30 days ago with a message today must appear in a today window")
	}
	if _, ok := today[f.ownerSession]; ok {
		t.Fatal("a session created today whose last message is 29 days old must not appear in a today window")
	}
}

// TestListAdminChatSessions_UserCountsFacet covers the user filter's dropdown
// counts: every option carries how much reviewing that person means, and the
// facet ignores the user scope so the selected option keeps its count.
func TestListAdminChatSessions_UserCountsFacet(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := newAdminChatFixture(t)

	countOf := func(resp AdminChatSessionListResponse, userID string) int {
		for _, entry := range resp.UserCounts {
			if entry.UserID == userID {
				return entry.Count
			}
		}
		return -1
	}

	// Unfiltered: the owner is the caller, so its count comes from its own row.
	all := f.list(t, url.Values{})
	if got := countOf(all, f.memberID); got != 1 {
		t.Fatalf("expected the member's facet count to be 1, got %d", got)
	}

	// A user scope narrows the rows but not the facet: the member's option
	// still shows how many conversations it would list.
	theirs := f.list(t, url.Values{"user": {f.memberID}})
	if got := countOf(theirs, f.memberID); got != 1 {
		t.Fatalf("the facet must ignore the user scope, got %d", got)
	}

	// A keyword narrows both, so a non-matching member drops out of the facet.
	invoice := f.list(t, url.Values{"q": {"invoice"}})
	if got := countOf(invoice, f.memberID); got != 1 {
		t.Fatalf("a matching keyword must keep the member's count, got %d", got)
	}
	if got := countOf(invoice, ""); got != -1 {
		t.Fatalf("expected no facet row for an empty user id, got %d", got)
	}
	other := f.list(t, url.Values{"q": {"roadmap draft"}})
	if got := countOf(other, f.memberID); got != -1 {
		t.Fatalf("a non-matching keyword must drop the member from the facet, got %d", got)
	}
}

// TestListAdminChatSessions_KeywordPagingAndFacet pins the keyword filter
// after it was folded into the match lateral: title hits, body hits and
// non-hits stay where they were, and only the first page carries the facet.
func TestListAdminChatSessions_KeywordPagingAndFacet(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := newAdminChatFixture(t)
	titleOnly := dbfx.ChatSession(t, f.agentID, testutil.Cols{"title": "Quarterly zebra review"})
	insertAdminChatMessage(t, titleOnly, "user", "Nothing to see in the body.")
	bodyOnly := dbfx.ChatSession(t, f.agentID, testutil.Cols{"title": "Unrelated title"})
	insertAdminChatMessage(t, bodyOnly, "user", "first message")
	insertAdminChatMessage(t, bodyOnly, "assistant", "The ZEBRA crossing is closed.")

	hits := f.sessionsByID(f.list(t, url.Values{"q": {"zebra"}}))
	if _, ok := hits[titleOnly]; !ok {
		t.Fatal("a title-only match must be listed")
	}
	body, ok := hits[bodyOnly]
	if !ok {
		t.Fatal("a body-only match must be listed")
	}
	if body.MatchSnippet == nil || body.MatchRole != "assistant" {
		t.Fatalf("a body match must carry its snippet and role, got %+v", body)
	}
	if _, ok := hits[f.ownerSession]; ok {
		t.Fatal("a non-matching session must not be listed")
	}

	first := f.list(t, url.Values{"q": {"zebra"}, "limit": {"1"}})
	if len(first.Sessions) != 1 || first.Total < 2 {
		t.Fatalf("expected one row of a larger total, got %d rows of %d", len(first.Sessions), first.Total)
	}
	if len(first.UserCounts) == 0 {
		t.Fatal("the first page must carry the user facet")
	}
	second := f.list(t, url.Values{"q": {"zebra"}, "limit": {"1"}, "offset": {"1"}})
	if len(second.Sessions) != 1 || second.Sessions[0].ID == first.Sessions[0].ID {
		t.Fatalf("the second page must hold the next row, got %+v", second.Sessions)
	}
	if len(second.UserCounts) != 0 {
		t.Fatalf("later pages must skip the facet, got %d entries", len(second.UserCounts))
	}
}

// TestListAdminChatSessions_RejectsPlainMember keeps the surface admin-only.
func TestListAdminChatSessions_RejectsPlainMember(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	memberID := dbfx.User(t, "Admin Chat Plain Member", "admin-chat-plain@multica.ai")
	dbfx.Member(t, testWorkspaceID, memberID, "member")

	req := newRequestAs(memberID, "GET", "/api/chat/admin/sessions", nil)
	req = withMemberWorkspaceCtx(t, req, memberID)
	w := httptest.NewRecorder()
	testHandler.ListAdminChatSessions(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("plain member: expected 403, got %d: %s", w.Code, w.Body.String())
	}
}

// TestListAdminChatSessions_RejectsTaskToken keeps an agent from reading the
// whole workspace's conversations through its admin owner's identity.
func TestListAdminChatSessions_RejectsTaskToken(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	req := newRequest("GET", "/api/chat/admin/sessions", nil)
	req = withChatTestWorkspaceCtx(t, req)
	req.Header.Set("X-Actor-Source", "task_token")
	w := httptest.NewRecorder()
	testHandler.ListAdminChatSessions(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("task token: expected 403, got %d: %s", w.Code, w.Body.String())
	}
}

// TestGetAdminChatSessionMessages_ReadsAnotherMembersTranscript is the read
// half: the admin can open the transcript the list points at.
func TestGetAdminChatSessionMessages_ReadsAnotherMembersTranscript(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	f := newAdminChatFixture(t)

	req := newRequest("GET", "/api/chat/admin/sessions/"+f.memberSession+"/messages", nil)
	req = withURLParam(req, "sessionId", f.memberSession)
	req = withChatTestWorkspaceCtx(t, req)
	w := httptest.NewRecorder()
	testHandler.GetAdminChatSessionMessages(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp AdminChatTranscriptResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode transcript: %v", err)
	}
	if len(resp.Messages) != 2 {
		t.Fatalf("expected 2 messages, got %d", len(resp.Messages))
	}
	if resp.Messages[0].Role != "user" || resp.Messages[1].Role != "assistant" {
		t.Fatalf("transcript must be oldest-first, got %q then %q", resp.Messages[0].Role, resp.Messages[1].Role)
	}
	if resp.Session.CreatorID != f.memberID {
		t.Fatalf("expected the transcript header to name the creator, got %s", resp.Session.CreatorID)
	}
	if resp.Total != 2 {
		t.Fatalf("expected total 2, got %d", resp.Total)
	}
}

// TestGetAdminChatSessionMessages_PagesWithinOneSecond pages a transcript
// whose rows all share one wall-clock second. Message created_at is serialized
// at whole seconds, so paging must follow the response's full-precision
// next_cursor; every row has to come back exactly once.
func TestGetAdminChatSessionMessages_PagesWithinOneSecond(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	agentID := createHandlerTestAgent(t, "AdminChatPagingAgent", []byte("[]"))
	sessionID := dbfx.ChatSession(t, agentID, testutil.Cols{"title": "Same-second paging"})
	base := time.Date(2026, 3, 4, 5, 6, 7, 0, time.UTC)
	want := map[string]bool{}
	for i := 0; i < 5; i++ {
		id := dbfx.Insert(t, "chat_message", testutil.Cols{
			"chat_session_id": sessionID,
			"role":            "user",
			"content":         "same second",
			"created_at":      base.Add(time.Duration(100+i*150) * time.Millisecond),
		})
		want[id] = true
	}

	seen := map[string]int{}
	query := url.Values{"limit": {"2"}}
	for page := 0; page < 10; page++ {
		req := newRequest("GET", "/api/chat/admin/sessions/"+sessionID+"/messages?"+query.Encode(), nil)
		req = withURLParam(req, "sessionId", sessionID)
		req = withChatTestWorkspaceCtx(t, req)
		w := httptest.NewRecorder()
		testHandler.GetAdminChatSessionMessages(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("page %d: expected 200, got %d: %s", page, w.Code, w.Body.String())
		}
		var resp AdminChatTranscriptResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode transcript: %v", err)
		}
		for _, m := range resp.Messages {
			seen[m.ID]++
		}
		// Only the newest page carries the header's total; older pages skip
		// the count.
		if wantTotal := map[bool]int{true: 5, false: 0}[page == 0]; resp.Total != wantTotal {
			t.Fatalf("page %d: expected total %d, got %d", page, wantTotal, resp.Total)
		}
		if !resp.HasMore {
			if resp.NextCursor != nil {
				t.Fatal("the last page must not carry a next cursor")
			}
			break
		}
		if resp.NextCursor == nil {
			t.Fatal("a page with has_more must carry a next cursor")
		}
		query = url.Values{
			"limit":             {"2"},
			"before_created_at": {resp.NextCursor.CreatedAt},
			"before_id":         {resp.NextCursor.ID},
		}
	}
	if len(seen) != len(want) {
		t.Fatalf("expected %d distinct messages across pages, got %d", len(want), len(seen))
	}
	for id, n := range seen {
		if !want[id] || n != 1 {
			t.Fatalf("message %s returned %d times (known=%v)", id, n, want[id])
		}
	}
}

// TestGetAdminChatSessionMessages_UnknownSessionIs404 distinguishes a missing
// session from another workspace's session.
func TestGetAdminChatSessionMessages_UnknownSessionIs404(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	missing := uuidToString(util.MustParseUUID("00000000-0000-4000-8000-000000000000"))
	req := newRequest("GET", "/api/chat/admin/sessions/"+missing+"/messages", nil)
	req = withURLParam(req, "sessionId", missing)
	req = withChatTestWorkspaceCtx(t, req)
	w := httptest.NewRecorder()
	testHandler.GetAdminChatSessionMessages(w, req)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d: %s", w.Code, w.Body.String())
	}
}

// withMemberWorkspaceCtx injects the member context a non-owner caller would
// carry, so the role gate sees their real role instead of the owner fixture's.
func withMemberWorkspaceCtx(t *testing.T, req *http.Request, userID string) *http.Request {
	t.Helper()
	memberRow, err := testHandler.Queries.GetMemberByUserAndWorkspace(context.Background(), db.GetMemberByUserAndWorkspaceParams{
		UserID:      util.MustParseUUID(userID),
		WorkspaceID: util.MustParseUUID(testWorkspaceID),
	})
	if err != nil {
		t.Fatalf("load member row: %v", err)
	}
	return req.WithContext(middleware.SetMemberContext(req.Context(), testWorkspaceID, memberRow))
}

// TestChatSearchSnippet_CaseMappingChangesByteLength covers runes whose
// lowercase form has a different UTF-8 length. The match must be located in
// the original content, or the window shifts and can index past its end.
func TestChatSearchSnippet_CaseMappingChangesByteLength(t *testing.T) {
	cases := []struct {
		name    string
		content string
		keyword string
		want    string
	}{
		// U+023A is 2 bytes; its lowercase U+2C65 is 3.
		{"lowercase grows", strings.Repeat("Ⱥ", 100) + "abc", "abc", "abc"},
		// U+212A KELVIN SIGN is 3 bytes; its lowercase is ASCII "k".
		{"lowercase shrinks", strings.Repeat("\u212A", 100) + "abc", "abc", "abc"},
		{"keyword case differs", "prefix " + strings.Repeat("x", 120) + " Roadmap here", "roadmap", "Roadmap"},
		{"no match truncates", "nothing to see", "absent", "nothing to see"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := chatSearchSnippet(tc.content, tc.keyword)
			if !strings.Contains(got, tc.want) {
				t.Fatalf("snippet %q does not contain %q", got, tc.want)
			}
			if !utf8.ValidString(got) {
				t.Fatalf("snippet %q is not valid UTF-8", got)
			}
		})
	}
}
