package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestFeedbackHubTaskAttachmentMetadata(t *testing.T) {
	hub := setupExperienceFeedbackHub(t)
	reviewer := seedMemberInWorkspace(t, hub, "member")
	guest := seedMemberInWorkspace(t, hub, "guest")
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Task evidence")
	id := seedUnboundAttachment(t, "evidence.log")
	store := installProxyModeStorage(t)
	store.put("/api/attachments/"+id+"/download", []byte("example"))

	request := func(user, trigger string) *http.Request {
		req := withURLParams(asUser(newRequest(http.MethodGet, "/api/attachments/"+id, nil), user), "id", id)
		req.Header.Set("X-Workspace-ID", hub)
		req.Header.Set("X-Actor-Source", "task_token")
		run := middleware.NewTaskRun(parseUUID(user), parseUUID(user), parseUUID(trigger), pgtype.UUID{})
		return req.WithContext(middleware.WithTaskRun(req.Context(), run))
	}
	read := func(req *http.Request, code int) {
		t.Helper()
		testutil.Call(t, testHandler.GetAttachmentByID, req).Want(code)
	}
	read(request(reviewer, reviewer), http.StatusNotFound)
	attachToFeedback(t, created.DisplayID, id)
	var meta AttachmentResponse
	testutil.Call(t, testHandler.GetAttachmentByID, request(reviewer, reviewer)).Want(http.StatusOK).JSON(&meta)
	if meta.ID != id || meta.Filename != "evidence.log" || meta.SizeBytes != 7 ||
		!strings.HasPrefix(meta.DownloadURL, "/api/attachments/"+id+"/signed-download?") {
		t.Fatal("expected a short-lived download for the bound evidence")
	}
	rec := httptest.NewRecorder()
	testHandler.DownloadAttachmentWithCapability(rec, withURLParams(httptest.NewRequest(http.MethodGet, meta.DownloadURL, nil), "id", id))
	if rec.Code != http.StatusOK || rec.Body.String() != "example" {
		t.Fatalf("download status %d, expected the original bytes", rec.Code)
	}
	read(request(reviewer, guest), http.StatusNotFound)
	read(request(reviewer, testUserID), http.StatusNotFound)
	other := request(reviewer, reviewer)
	other.Header.Set("X-Workspace-ID", uuid.NewString())
	read(other, http.StatusNotFound)
	for _, actor := range []string{"", "mcp"} {
		req := request(reviewer, reviewer)
		req.Header.Set("X-Actor-Source", actor)
		read(req, http.StatusNotFound)
	}
	// Generic downloads stay workspace-bound. Removing the binding also
	// prevents any fresh metadata from being issued.
	testutil.Call(t, testHandler.DownloadAttachment, request(reviewer, reviewer)).Want(http.StatusNotFound)
	deleteAttachmentAsUploader(t, testHandler, id)
	read(request(reviewer, reviewer), http.StatusNotFound)
}

func seedUnboundAttachment(t *testing.T, filename string) string {
	t.Helper()
	id := uuid.NewString()
	if _, err := testHandler.Queries.CreateAttachment(t.Context(), db.CreateAttachmentParams{
		ID: parseUUID(id), WorkspaceID: parseUUID(testWorkspaceID), UploaderType: "member", UploaderID: parseUUID(testUserID),
		Filename: filename, Url: "/api/attachments/" + id + "/download", ContentType: "text/plain", SizeBytes: 7,
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = testPool.Exec(context.Background(), `DELETE FROM attachment WHERE id = $1`, id) })
	return id
}

func attachToFeedback(t *testing.T, ref, attachmentID string) {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+ref+"/attachments", map[string]any{"attachment_id": attachmentID}), testUserID),
		"id", testWorkspaceID, "ref", ref,
	)
	testutil.Call(t, testHandler.AddExperienceFeedbackAttachment, req).Want(http.StatusCreated)
}

func deleteAttachmentAsUploader(t *testing.T, h *Handler, attachmentID string) {
	t.Helper()
	req := withURLParams(asUser(newRequest(http.MethodDelete, "/api/attachments/"+attachmentID, nil), testUserID), "id", attachmentID)
	req.Header.Set("X-Workspace-ID", testWorkspaceID)
	testutil.Call(t, h.DeleteAttachment, req).Want(http.StatusNoContent)
}

// Removing a file is part of the history kept in the hub, and both entries
// still name the file after its row is gone.
func TestFeedbackAttachmentRemovalIsRecorded(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	manager := seedMemberInWorkspace(t, hubID, "member")
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Attachment history")
	id := seedUnboundAttachment(t, "evidence.log")
	attachToFeedback(t, created.DisplayID, id)

	notified := map[string]int{}
	h := *testHandler
	h.Bus = events.New()
	h.Bus.Subscribe(protocol.EventFeedbackChanged, func(e events.Event) { notified[e.WorkspaceID]++ })
	// Feedback deletion locks the feedback before its files. The removal
	// holds the file, so it must finish while somebody holds the feedback.
	tx, err := testPool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err := db.New(tx).LockFeedbackLinks(t.Context(), db.LockFeedbackLinksParams{WorkspaceID: parseUUID(hubID), ID: parseUUID(created.ID)}); err != nil {
		t.Fatal(err)
	}
	deleteAttachmentAsUploader(t, &h, id)
	if err := tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	if notified[hubID] != 1 || notified[testWorkspaceID] != 1 {
		t.Errorf("feedback change events = %v, want one for the hub and one for the source workspace", notified)
	}

	attachmentEvents := func() []ExperienceFeedbackEventView {
		t.Helper()
		detail, _ := feedbackTimelineAs(t, hubID, manager, created.DisplayID)
		var out []ExperienceFeedbackEventView
		for _, ev := range detail.Events {
			if ev.Attachment != nil {
				out = append(out, ev)
			}
		}
		return out
	}
	check := func(step string) {
		t.Helper()
		got := attachmentEvents()
		if len(got) != 2 || got[0].Action != "attachment_added" || got[1].Action != "attachment_removed" {
			t.Fatalf("%s: attachment events = %+v, want added then removed", step, got)
		}
		for _, ev := range got {
			if ev.Attachment.ID != id || ev.Attachment.Filename != "evidence.log" || ev.ActorType != "member" || ev.ActorID != testUserID {
				t.Errorf("%s: %s = %+v by %s %s", step, ev.Action, ev.Attachment, ev.ActorType, ev.ActorID)
			}
		}
	}
	check("new entries")
	// Entries written before the name was recorded.
	if _, err := testPool.Exec(t.Context(), `UPDATE experience_feedback_event SET payload = payload - 'filename' WHERE feedback_id = $1 AND payload->>'action' = 'attachment_added'`, created.ID); err != nil {
		t.Fatal(err)
	}
	check("older added entry")
}

func TestDeletingOtherAttachmentsWritesNoFeedbackEvent(t *testing.T) {
	withExperienceFeedbackV1(t)
	issueID := seedExperienceFeedbackIssue(t)
	id := seedUnboundAttachment(t, "issue.log")
	if _, err := testPool.Exec(t.Context(), `UPDATE attachment SET issue_id = $2 WHERE id = $1`, id, issueID); err != nil {
		t.Fatal(err)
	}
	deleteAttachmentAsUploader(t, testHandler, id)
	var n int
	if err := testPool.QueryRow(t.Context(), `SELECT count(*) FROM experience_feedback_event WHERE payload->>'attachment_id' = $1`, id).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("%d feedback events for an issue attachment, want none", n)
	}
}
