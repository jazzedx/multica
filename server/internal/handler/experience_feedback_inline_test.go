package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
)

func seedFeedbackImage(t *testing.T) (string, string) {
	t.Helper()
	id := seedUnboundAttachment(t, "screenshot.png")
	if _, err := testPool.Exec(t.Context(), "UPDATE attachment SET content_type='image/png' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	return id, "![screenshot.png](" + util.AttachmentDownloadPath(id) + ")"
}

func TestFeedbackHubLegacyInlineImage(t *testing.T) {
	hub := setupExperienceFeedbackHub(t)
	reviewer := seedMemberInWorkspace(t, hub, "member")
	guest := seedMemberInWorkspace(t, hub, "guest")
	id, _ := seedFeedbackImage(t)
	path := util.AttachmentDownloadPath(id)
	orig := testHandler.cfg.PublicURL
	testHandler.cfg.PublicURL = "https://feedback.example.org"
	t.Cleanup(func() { testHandler.cfg.PublicURL = orig })
	image := "![image.png](" + testHandler.cfg.PublicURL + path + ")"
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Existing inline evidence")
	setBody := func(ref, body string) {
		t.Helper()
		if _, err := testPool.Exec(t.Context(), "UPDATE experience_feedback SET body=$2 WHERE id=$1", ref, body); err != nil {
			t.Fatal(err)
		}
	}
	setBody(created.ID, image)
	installProxyModeStorage(t).put(path, []byte("example"))
	task := func(trigger string) *http.Request {
		req := withURLParams(asUser(newRequest(http.MethodGet, "/api/attachments/"+id, nil), reviewer), "id", id)
		req.Header.Set("X-Workspace-ID", hub)
		req.Header.Set("X-Actor-Source", "task_token")
		run := middleware.NewTaskRun(parseUUID(reviewer), pgtype.UUID{}, optionalUUID(trigger), pgtype.UUID{})
		return req.WithContext(middleware.WithTaskRun(req.Context(), run))
	}
	deny := func(req *http.Request) {
		t.Helper()
		testutil.Call(t, testHandler.GetAttachmentByID, req).Want(http.StatusNotFound)
	}
	deny(task(""))
	deny(task(guest))
	// An agent belonging to a different person cannot act for the trigger.
	otherOwner := middleware.NewTaskRun(parseUUID(reviewer), parseUUID(seedMemberInWorkspace(t, hub, "member")), parseUUID(reviewer), pgtype.UUID{})
	denied := task(reviewer)
	deny(denied.WithContext(middleware.WithTaskRun(denied.Context(), otherOwner)))
	deny(task(testUserID))
	testutil.Call(t, testHandler.DownloadAttachment, task(reviewer)).Want(http.StatusNotFound)
	var meta AttachmentResponse
	testutil.Call(t, testHandler.GetAttachmentByID, task(reviewer)).Want(http.StatusOK).JSON(&meta)
	if meta.ID != id || meta.URL != "" || meta.WorkspaceID != "" || meta.UploaderID != "" || meta.DownloadURL == "" {
		t.Fatal("unexpected capability metadata")
	}
	rec := httptest.NewRecorder()
	testHandler.DownloadAttachmentWithCapability(rec, withURLParams(httptest.NewRequest(http.MethodGet, meta.DownloadURL, nil), "id", id))
	if rec.Code != http.StatusOK || rec.Body.String() != "example" {
		t.Fatal("missing original contents")
	}
	a, err := testHandler.Queries.GetAttachmentByIDOnly(t.Context(), parseUUID(id))
	if err != nil || a.FeedbackID.Valid {
		t.Fatal("reading a legacy image must not mutate it")
	}
	shared := task(seedMemberInWorkspace(t, hub, "member"))
	testutil.Call(t, testHandler.GetAttachmentByID, shared).Want(http.StatusOK)
	other := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Another report")
	setBody(other.ID, image)
	deny(task(reviewer))
	setBody(other.ID, "no image")
	setBody(created.ID, "image removed")
	deny(task(reviewer))
	setBody(created.ID, image)
	// A hub manager must not be able to add an image on the reporter's behalf.
	if _, err := testPool.Exec(t.Context(), `INSERT INTO experience_feedback_event(workspace_id,feedback_id,kind,actor_type,actor_id,payload)
	    VALUES ($1,$2,'system','member',$3,'{"action":"updated","changes":[{"field":"body"}]}')`, hub, created.ID, reviewer); err != nil {
		t.Fatal(err)
	}
	deny(task(reviewer))
}

func TestFeedbackBindPastedImages(t *testing.T) {
	setupExperienceFeedbackHub(t)
	withExperienceFeedbackV1(t)
	first, image := seedFeedbackImage(t)
	explicit, duplicate := seedFeedbackImage(t)
	foreign, other := seedFeedbackImage(t)
	otherUser := seedMemberInWorkspace(t, testWorkspaceID, "member")
	if _, err := testPool.Exec(t.Context(), "UPDATE attachment SET uploader_id=$2 WHERE id=$1", foreign, otherUser); err != nil {
		t.Fatal(err)
	}
	linkID, _ := seedFeedbackImage(t)
	body := image + "\n" + image + "\n" + duplicate + "\n" + other + "\n[ordinary](" + util.AttachmentDownloadPath(linkID) + ")"
	route := "/api/workspaces/" + testWorkspaceID + "/experience-feedback"
	create := func() *http.Request {
		req := withURLParams(asUser(newRequest(http.MethodPost, route, map[string]any{
			"type_key": "problem", "title": "Paste", "scene_key": "feedback.hub", "body": body, "attachment_ids": []string{explicit},
		}), testUserID), "id", testWorkspaceID)
		req.Header.Set("Idempotency-Key", "paste-"+first)
		return req
	}
	var saved ExperienceFeedbackCreateResponse
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, create()).Want(http.StatusCreated).JSON(&saved)
	check := func(id string, bound bool) {
		t.Helper()
		row, err := testHandler.Queries.GetAttachmentByIDOnly(t.Context(), parseUUID(id))
		if err != nil || row.FeedbackID.Valid != bound || bound && row.FeedbackID != parseUUID(saved.ID) {
			t.Fatalf("file %s: want bound=%v, err=%v", id, bound, err)
		}
	}
	check(first, true)
	check(explicit, true)
	check(foreign, false)
	check(linkID, false)
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, create()).Want(http.StatusOK)
	added, extra := seedFeedbackImage(t)
	edit := withURLParams(asUser(newRequest(http.MethodPut, route+"/"+saved.DisplayID, map[string]any{
		"title": "Paste", "scene_key": "feedback.hub", "body": body + "\n" + extra,
	}), testUserID), "id", testWorkspaceID, "ref", saved.DisplayID)
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, edit).Want(http.StatusOK)
	check(added, true)
	check(first, true)
	check(foreign, false)
}

// Editing the feedback in the hub must never adopt a source member's upload.
func TestFeedbackHubEditorCannotClaimImage(t *testing.T) {
	hub := setupExperienceFeedbackHub(t)
	manager := seedMemberInWorkspace(t, hub, "member")
	id, image := seedFeedbackImage(t)
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Original")
	req := withURLParams(asUser(newRequest(http.MethodPut, "/api/workspaces/"+hub+"/experience-feedback/"+created.DisplayID, map[string]any{
		"title": "Edited", "scene_key": "feedback.hub", "body": image,
	}), manager), "id", hub, "ref", created.DisplayID)
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, req).Want(http.StatusOK)
	row, err := testHandler.Queries.GetAttachmentByIDOnly(t.Context(), parseUUID(id))
	if err != nil || row.FeedbackID.Valid {
		t.Fatal("editor must not claim the reporter's image")
	}
	read := withURLParams(asUser(newRequest(http.MethodGet, "/api/attachments/"+id, nil), manager), "id", id)
	read.Header.Set("X-Workspace-ID", hub)
	read.Header.Set("X-Actor-Source", "task_token")
	user := parseUUID(manager)
	run := middleware.NewTaskRun(user, user, user, pgtype.UUID{})
	testutil.Call(t, testHandler.GetAttachmentByID, read.WithContext(middleware.WithTaskRun(read.Context(), run))).Want(http.StatusNotFound)
}
