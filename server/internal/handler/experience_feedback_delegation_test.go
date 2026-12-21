package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const feedbackTestAgentID = "11111111-1111-4111-8111-111111111111"

// withFeedbackTaskToken simulates what the auth middleware stamps for a mat_
// task token whose run was triggered by originatorID. A nil originator models
// a run no human triggered (system/webhook), which has no initiator.
func withFeedbackTaskToken(req *http.Request, agentID string, originator *string) *http.Request {
	req.Header.Set("X-Actor-Source", "task_token")
	req.Header.Set("X-Agent-ID", agentID)
	req.Header.Set("X-Task-ID", feedbackTestAgentID)
	run := middleware.NewTaskRun(parseUUID(testUserID), parseUUID(testUserID), pgtype.UUID{}, pgtype.UUID{})
	if originator != nil {
		run.OriginatorID = parseUUID(*originator)
	}
	return req.WithContext(middleware.WithTaskRun(req.Context(), run))
}

func createFeedbackViaHandler(t *testing.T, title, body string) ExperienceFeedbackCreateResponse {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     title,
			"body":      body,
			"scene_key": "feedback.hub",
		}), testUserID),
		"id", testWorkspaceID,
	)
	var created ExperienceFeedbackCreateResponse
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, req).Want(http.StatusCreated).JSON(&created)
	return created
}

func TestExperienceFeedbackSearchMatchesBodyWhenAsked(t *testing.T) {
	withExperienceFeedbackV1(t)
	needle := "zq-body-only-" + uuid.NewString()[:8]
	created := createFeedbackViaHandler(t, "Unique title "+uuid.NewString()[:8], "details contain "+needle)

	list := func(searchIn string) []ExperienceFeedbackListItem {
		path := "/api/workspaces/" + testWorkspaceID + "/experience-feedback?q=" + needle
		if searchIn != "" {
			path += "&search_in=" + searchIn
		}
		req := withURLParams(
			asUser(newRequest(http.MethodGet, path, nil), testUserID),
			"id", testWorkspaceID,
		)
		var out struct {
			Items []ExperienceFeedbackListItem `json:"items"`
			Total int64                        `json:"total"`
		}
		testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&out)
		return out.Items
	}

	// Default keeps the web behaviour: title only.
	if items := list(""); len(items) != 0 {
		t.Fatalf("default title search returned %d items, want 0", len(items))
	}
	if items := list("title"); len(items) != 0 {
		t.Fatalf("title search returned %d items, want 0", len(items))
	}
	items := list("all")
	if len(items) != 1 || items[0].DisplayID != created.DisplayID {
		t.Fatalf("search_in=all items = %+v, want only %s", items, created.DisplayID)
	}
	if items := list("body"); len(items) != 1 || items[0].DisplayID != created.DisplayID {
		t.Fatalf("search_in=body items = %+v, want only %s", items, created.DisplayID)
	}
}

func TestExperienceFeedbackSearchHonoursFiltersAndPaging(t *testing.T) {
	withExperienceFeedbackV1(t)
	needle := "zq-filter-" + uuid.NewString()[:8]
	first := createFeedbackViaHandler(t, "Filter one "+needle, "")
	second := createFeedbackViaHandler(t, "Filter two "+needle, "")

	path := "/api/workspaces/" + testWorkspaceID + "/experience-feedback?q=" + needle +
		"&scene_key=feedback.hub&statuses=pending&page=2&page_size=1"
	req := withURLParams(asUser(newRequest(http.MethodGet, path, nil), testUserID), "id", testWorkspaceID)
	var out struct {
		Items []ExperienceFeedbackListItem `json:"items"`
		Total int64                        `json:"total"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&out)
	if out.Total != 2 || len(out.Items) != 1 {
		t.Fatalf("page 2 total=%d items=%d, want 2 and 1", out.Total, len(out.Items))
	}
	if out.Items[0].DisplayID != first.DisplayID && out.Items[0].DisplayID != second.DisplayID {
		t.Fatalf("page 2 item = %s, want one of the two fixture feedbacks", out.Items[0].DisplayID)
	}
}

func TestExperienceFeedbackListCapsOversizedPage(t *testing.T) {
	withExperienceFeedbackV1(t)
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?page_size=100", nil), testUserID),
		"id", testWorkspaceID,
	)
	var out struct {
		PageSize int `json:"page_size"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&out)
	if out.PageSize != 50 {
		t.Fatalf("page_size = %d, want the cap of 50", out.PageSize)
	}
}

func TestExperienceFeedbackCreateRejectsOversizedRequests(t *testing.T) {
	withExperienceFeedbackV1(t)
	countBefore := experienceFeedbackCount(t)
	post := func(body map[string]any) *testutil.Response {
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", body), testUserID),
			"id", testWorkspaceID,
		)
		return testutil.Call(t, testHandler.CreateExperienceFeedbackItem, req)
	}

	ids := make([]string, experienceFeedbackMaxCreateAttachments+1)
	for i := range ids {
		ids[i] = uuid.NewString()
	}
	post(map[string]any{
		"type_key":       "problem",
		"title":          "Too many attachments",
		"scene_key":      "feedback.hub",
		"attachment_ids": ids,
	}).Want(http.StatusBadRequest)

	post(map[string]any{
		"type_key":  "problem",
		"title":     "Oversized body",
		"body":      strings.Repeat("x", experienceFeedbackContentBodyLimit),
		"scene_key": "feedback.hub",
	}).Want(http.StatusRequestEntityTooLarge)

	if got := experienceFeedbackCount(t); got != countBefore {
		t.Fatalf("rejected creates changed feedback count from %d to %d", countBefore, got)
	}
}

func TestExperienceFeedbackAgentCreateUsesTokenOriginator(t *testing.T) {
	withExperienceFeedbackV1(t)
	agentID := createHandlerTestAgent(t, "feedback-delegated-agent", nil)

	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "requirement",
			"title":     "Delegated feedback " + uuid.NewString()[:8],
			"body":      "submitted by an agent",
			"scene_key": "feedback.hub",
		}), testUserID),
		"id", testWorkspaceID,
	)
	req = withFeedbackTaskToken(req, agentID, &testUserID)
	var resp ExperienceFeedbackCreateResponse
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, req).Want(http.StatusCreated).JSON(&resp)
	if resp.Reporter.Type != "member" || resp.Reporter.ID != testUserID {
		t.Fatalf("reporter = %+v, want the originator member %s", resp.Reporter, testUserID)
	}
	if resp.SubmittedBy == nil || resp.SubmittedBy.Type != "agent" || resp.SubmittedBy.ID != agentID {
		t.Fatalf("submitted_by = %+v, want the acting agent %s", resp.SubmittedBy, agentID)
	}
	if len(resp.Events) == 0 || resp.Events[0].ActorType != "agent" || resp.Events[0].ActorID != agentID {
		t.Fatalf("events = %+v, want the create event attributed to the agent", resp.Events)
	}
	// Timeline and submitter names are resolved in one batch.
	if resp.SubmittedBy.Name != "feedback-delegated-agent" || resp.Events[0].ActorName != "feedback-delegated-agent" {
		t.Fatalf("names submitted_by=%q event=%q, want the agent name", resp.SubmittedBy.Name, resp.Events[0].ActorName)
	}

	// Comment authors are resolved in one batch as well.
	commentReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+resp.DisplayID+"/comments", map[string]any{
			"content": "first",
		}), testUserID),
		"id", testWorkspaceID, "ref", resp.DisplayID,
	)
	testutil.Call(t, testHandler.CreateExperienceFeedbackComment, commentReq).Want(http.StatusCreated)
	listReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+resp.DisplayID+"/comments", nil), testUserID),
		"id", testWorkspaceID, "ref", resp.DisplayID,
	)
	var comments struct {
		Items []ExperienceFeedbackCommentView `json:"items"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedbackComments, listReq).Want(http.StatusOK).JSON(&comments)
	if len(comments.Items) != 1 || comments.Items[0].AuthorName == "" {
		t.Fatalf("comments = %+v, want one comment with its author name", comments.Items)
	}
}

func TestExperienceFeedbackAgentWriteRefusedWithoutInitiator(t *testing.T) {
	withExperienceFeedbackV1(t)
	agentID := createHandlerTestAgent(t, "feedback-delegated-agent", nil)

	countBefore := experienceFeedbackCount(t)
	stranger := uuid.NewString()

	cases := []struct {
		name       string
		originator *string
		want       int
	}{
		// No initiator in the token: refused with the explicit error code.
		{"no originator", nil, http.StatusForbidden},
		// The role cap already refuses a run whose initiator is not in the
		// workspace, which surfaces as the same not-found as any non-member.
		{"originator not a member", &stranger, http.StatusNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := withURLParams(
				asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
					"type_key":  "problem",
					"title":     "Should not be created " + uuid.NewString()[:8],
					"body":      "",
					"scene_key": "feedback.hub",
				}), testUserID),
				"id", testWorkspaceID,
			)
			req = withFeedbackTaskToken(req, agentID, tc.originator)
			testutil.Call(t, testHandler.CreateExperienceFeedbackItem, req).Want(tc.want)
		})
	}
	if got := experienceFeedbackCount(t); got != countBefore {
		t.Fatalf("refused creates changed feedback count from %d to %d", countBefore, got)
	}
}

func experienceFeedbackCount(t *testing.T) int64 {
	t.Helper()
	var total int64
	if err := testPool.QueryRow(context.Background(),
		`SELECT count(*) FROM experience_feedback WHERE workspace_id = $1`, testWorkspaceID,
	).Scan(&total); err != nil {
		t.Fatalf("count feedback: %v", err)
	}
	return total
}

func TestExperienceFeedbackCreateIdempotencyReplayAndConflict(t *testing.T) {
	withExperienceFeedbackV1(t)
	key := "idem-" + uuid.NewString()
	payload := map[string]any{
		"type_key":  "problem",
		"title":     "Idempotent feedback " + uuid.NewString()[:8],
		"body":      "created once",
		"scene_key": "feedback.hub",
	}
	post := func(body map[string]any) *http.Request {
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", body), testUserID),
			"id", testWorkspaceID,
		)
		req.Header.Set("Idempotency-Key", key)
		return req
	}

	var first ExperienceFeedbackCreateResponse
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, post(payload)).Want(http.StatusCreated).JSON(&first)
	if first.Replayed || first.IdempotencyKey != key {
		t.Fatalf("first response replayed=%v key=%q, want new with key", first.Replayed, first.IdempotencyKey)
	}

	var replay ExperienceFeedbackCreateResponse
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, post(payload)).Want(http.StatusOK).JSON(&replay)
	if !replay.Replayed || replay.ID != first.ID || replay.DisplayID != first.DisplayID {
		t.Fatalf("replay = %+v, want replayed original %s", replay, first.DisplayID)
	}

	changed := map[string]any{
		"type_key":  "problem",
		"title":     "Different title " + uuid.NewString()[:8],
		"body":      "created once",
		"scene_key": "feedback.hub",
	}
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, post(changed)).Want(http.StatusConflict)

	// Another person, or an agent run, reusing the key with the same payload
	// gets a conflict instead of the first reporter's feedback.
	other := seedExperienceFeedbackMember(t, "member")
	otherReq := post(payload)
	otherReq.Header.Set("X-User-ID", other)
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, otherReq).Want(http.StatusConflict)
	agentID := createHandlerTestAgent(t, "feedback-idempotency-agent", nil)
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, withFeedbackTaskToken(post(payload), agentID, &testUserID)).Want(http.StatusConflict)
}

func TestExperienceFeedbackAgentCommentAndTransitionAreAttributed(t *testing.T) {
	withExperienceFeedbackV1(t)
	agentID := createHandlerTestAgent(t, "feedback-delegated-agent", nil)
	created := createFeedbackViaHandler(t, "Talk to agent "+uuid.NewString()[:8], "")

	commentReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/comments", map[string]any{
			"content": "agent comment",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	commentReq = withFeedbackTaskToken(commentReq, agentID, &testUserID)
	var comment ExperienceFeedbackCommentView
	testutil.Call(t, testHandler.CreateExperienceFeedbackComment, commentReq).Want(http.StatusCreated).JSON(&comment)
	if comment.AuthorType != "agent" || comment.AuthorID != agentID {
		t.Fatalf("comment author = %s/%s, want agent/%s", comment.AuthorType, comment.AuthorID, agentID)
	}

	transitionReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action": "accept",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	transitionReq = withFeedbackTaskToken(transitionReq, agentID, &testUserID)
	var moved ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, transitionReq).Want(http.StatusOK).JSON(&moved)
	if moved.Status != "accepted" {
		t.Fatalf("status = %s, want accepted", moved.Status)
	}

	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusOK).JSON(&detail)
	sawAgentTransition := false
	for _, ev := range detail.Events {
		if ev.Kind == "status_change" && ev.ActorType == "agent" && ev.ActorID == agentID {
			sawAgentTransition = true
		}
	}
	if !sawAgentTransition {
		t.Fatalf("events = %+v, want a status change attributed to the agent", detail.Events)
	}
}

func TestExperienceFeedbackAttachmentBinding(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createFeedbackViaHandler(t, "Attachment feedback "+uuid.NewString()[:8], "")

	attachmentID := uuid.NewString()
	if _, err := testHandler.Queries.CreateAttachment(context.Background(), db.CreateAttachmentParams{
		ID:           parseUUID(attachmentID),
		WorkspaceID:  parseUUID(testWorkspaceID),
		UploaderType: "member",
		UploaderID:   parseUUID(testUserID),
		Filename:     "evidence.txt",
		Url:          "/api/attachments/" + attachmentID + "/download",
		ContentType:  "text/plain",
		SizeBytes:    7,
	}); err != nil {
		t.Fatalf("create attachment fixture: %v", err)
	}
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM attachment WHERE id = $1`, attachmentID)
	})

	otherReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/attachments", map[string]any{
			"attachment_id": attachmentID,
		}), seedExperienceFeedbackMember(t, "member")),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.AddExperienceFeedbackAttachment, otherReq).Want(http.StatusBadRequest)
	bindReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/attachments", map[string]any{
			"attachment_id": attachmentID,
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var bound ExperienceFeedbackAttachmentView
	testutil.Call(t, testHandler.AddExperienceFeedbackAttachment, bindReq).Want(http.StatusCreated).JSON(&bound)
	if bound.ID != attachmentID || bound.Filename != "evidence.txt" {
		t.Fatalf("bound attachment = %+v", bound)
	}

	// Binding the same attachment again is refused: it already belongs to a feedback.
	bindAgain := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/attachments", map[string]any{
			"attachment_id": attachmentID,
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.AddExperienceFeedbackAttachment, bindAgain).Want(http.StatusBadRequest)

	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusOK).JSON(&detail)
	if len(detail.Attachments) != 1 || detail.Attachments[0].ID != attachmentID {
		t.Fatalf("detail attachments = %+v, want the bound attachment", detail.Attachments)
	}
}

func TestExperienceFeedbackReplayDropsOnlyOwnDuplicateUpload(t *testing.T) {
	withExperienceFeedbackV1(t)
	key := "replay-attach-" + uuid.NewString()
	title := "Replay attachments " + uuid.NewString()[:8]
	createAttachment := func(uploaderType, uploaderID, filename string) string {
		t.Helper()
		id := uuid.NewString()
		if _, err := testHandler.Queries.CreateAttachment(context.Background(), db.CreateAttachmentParams{
			ID:           parseUUID(id),
			WorkspaceID:  parseUUID(testWorkspaceID),
			UploaderType: uploaderType,
			UploaderID:   parseUUID(uploaderID),
			Filename:     filename,
			Url:          "workspaces/" + testWorkspaceID + "/" + id + ".txt",
			ContentType:  "text/plain",
			SizeBytes:    5,
		}); err != nil {
			t.Fatalf("create attachment fixture: %v", err)
		}
		t.Cleanup(func() {
			testPool.Exec(context.Background(), `DELETE FROM attachment WHERE id = $1`, id)
		})
		return id
	}
	post := func(attachmentIDs ...string) *http.Request {
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
				"type_key":       "problem",
				"title":          title,
				"body":           "",
				"scene_key":      "feedback.hub",
				"attachment_ids": attachmentIDs,
			}), testUserID),
			"id", testWorkspaceID,
		)
		req.Header.Set("Idempotency-Key", key)
		return req
	}

	original := createAttachment("member", testUserID, "dup.txt")
	var first ExperienceFeedbackCreateResponse
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, post(original)).Want(http.StatusCreated).JSON(&first)

	// The retry uploaded the same file again: the duplicate row and its object
	// are cleaned up and the original attachment stays bound.
	retry := createAttachment("member", testUserID, "dup.txt")
	var replay ExperienceFeedbackCreateResponse
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, post(retry)).Want(http.StatusOK).JSON(&replay)
	if !replay.Replayed || len(replay.Attachments) != 1 || replay.Attachments[0].ID != original {
		t.Fatalf("replay = %+v, want only the original attachment %s", replay.Attachments, original)
	}
	if _, err := testHandler.Queries.GetAttachment(context.Background(), db.GetAttachmentParams{
		ID:          parseUUID(retry),
		WorkspaceID: parseUUID(testWorkspaceID),
	}); err == nil {
		t.Fatalf("retry upload %s should have been deleted", retry)
	}

	// An upload someone else made is never removed as a retry duplicate.
	foreign := createAttachment("agent", uuid.NewString(), "dup.txt")
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, post(foreign)).Want(http.StatusBadRequest)
	if _, err := testHandler.Queries.GetAttachment(context.Background(), db.GetAttachmentParams{
		ID:          parseUUID(foreign),
		WorkspaceID: parseUUID(testWorkspaceID),
	}); err != nil {
		t.Fatalf("foreign upload %s should have been left alone: %v", foreign, err)
	}
}

func TestExperienceFeedbackTypesListsScenes(t *testing.T) {
	withExperienceFeedbackV1(t)
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/types", nil), testUserID),
		"id", testWorkspaceID,
	)
	var out struct {
		Types  []ExperienceFeedbackTypeView  `json:"types"`
		Scenes []ExperienceFeedbackSceneView `json:"scenes"`
	}
	testutil.Call(t, testHandler.GetExperienceFeedbackTypes, req).Want(http.StatusOK).JSON(&out)
	if len(out.Types) != 3 || len(out.Scenes) == 0 {
		t.Fatalf("types=%d scenes=%d, want 3 types and a scene list", len(out.Types), len(out.Scenes))
	}
	keys := make(map[string]bool, len(out.Scenes))
	for _, s := range out.Scenes {
		keys[s.Key] = true
	}
	for _, want := range []string{
		"feedback.hub",
		"boards.collab.task",
		"boards.collab.pipeline",
		"boards.collab.ops",
		"boards.collab.delivery",
		"boards.collab.workbench",
	} {
		if !keys[want] {
			t.Fatalf("scenes missing %s: %+v", want, out.Scenes)
		}
	}
}

func TestRequireFeedbackWriterRejectsExternalMachineActors(t *testing.T) {
	cases := []struct {
		name   string
		source string
		want   int
	}{
		{"human", "", http.StatusOK},
		{"task token", "task_token", http.StatusOK},
		{"mcp", "mcp", http.StatusForbidden},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", nil)
			if tc.source != "" {
				req.Header.Set("X-Actor-Source", tc.source)
			}
			rec := httptest.NewRecorder()
			RequireFeedbackWriter(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(http.StatusOK)
			})).ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d (body %s)", rec.Code, tc.want, rec.Body.String())
			}
		})
	}
}

func TestExperienceFeedbackFollowUpUploadFromSource(t *testing.T) {
	hub := setupExperienceFeedbackHub(t)
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Follow-up evidence "+uuid.NewString())
	other := seedMemberInWorkspace(t, testWorkspaceID, "member")
	reviewer := seedMemberInWorkspace(t, hub, "member")
	upload := func(workspace, user string) string {
		t.Helper()
		id := uuid.NewString()
		_, err := testHandler.Queries.CreateAttachment(t.Context(), db.CreateAttachmentParams{
			ID: parseUUID(id), WorkspaceID: parseUUID(workspace), UploaderType: "member", UploaderID: parseUUID(user),
			Filename: "evidence.log", Url: "/api/attachments/" + id + "/download", ContentType: "text/plain", SizeBytes: 7,
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { testPool.Exec(context.Background(), "DELETE FROM attachment WHERE id=$1", id) })
		return id
	}
	bind := func(user, id string, code int) {
		t.Helper()
		req := withURLParams(asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/attachments", map[string]any{"attachment_id": id}), user), "id", testWorkspaceID, "ref", created.DisplayID)
		testutil.Call(t, testHandler.AddExperienceFeedbackAttachment, req).Want(code)
	}
	detail := func(ws, user string) []ExperienceFeedbackAttachmentView {
		t.Helper()
		req := withURLParams(asUser(newRequest(http.MethodGet, "/api/workspaces/"+ws+"/experience-feedback/"+created.DisplayID, nil), user), "id", ws, "ref", created.DisplayID)
		var got ExperienceFeedbackDetailResponse
		testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusOK).JSON(&got)
		return got.Attachments
	}
	notMine := upload(testWorkspaceID, other)
	bind(other, notMine, http.StatusForbidden)
	bind(testUserID, notMine, http.StatusBadRequest)
	bind(testUserID, upload(hub, testUserID), http.StatusBadRequest)
	id := upload(testWorkspaceID, testUserID)
	bind(testUserID, id, http.StatusCreated)
	if got := detail(testWorkspaceID, testUserID); len(got) != 1 || got[0].ID != id || got[0].URL == "" || !got[0].CanRemove {
		t.Fatalf("uploader view: %+v", got)
	}
	if got := detail(testWorkspaceID, other); len(got) != 1 || got[0].CanRemove {
		t.Fatalf("other member view: %+v", got)
	}
	if got := detail(hub, reviewer); len(got) != 1 || got[0].URL == "" || got[0].CanRemove {
		t.Fatalf("hub view: %+v", got)
	}
	// A hub reviewer can read the file bound to the visible feedback through
	// the same stable URL used by the inline image in the feedback body.
	store := &mockStorage{}
	origStorage, origCfg, origSigner := testHandler.Storage, testHandler.cfg, testHandler.CFSigner
	testHandler.Storage = store
	testHandler.cfg.AttachmentDownloadMode = "proxy"
	testHandler.CFSigner = nil
	t.Cleanup(func() {
		testHandler.Storage = origStorage
		testHandler.cfg = origCfg
		testHandler.CFSigner = origSigner
	})
	store.put("/api/attachments/"+id+"/download", []byte("feedback image"))
	downloadReq := httptest.NewRequest(http.MethodGet, "/api/attachments/"+id+"/download", nil)
	downloadReq.Header.Set("X-User-ID", reviewer)
	downloadResp := httptest.NewRecorder()
	newDownloadRouter().ServeHTTP(downloadResp, downloadReq)
	if downloadResp.Code != http.StatusOK || downloadResp.Body.String() != "feedback image" {
		t.Fatalf("hub attachment download = %d %q, want 200 and feedback image", downloadResp.Code, downloadResp.Body.String())
	}
	remove := func(user string, code int) {
		t.Helper()
		req := withURLParams(asUser(newRequest(http.MethodDelete, "/api/attachments/"+id, nil), user), "id", id)
		req.Header.Set("X-Workspace-ID", testWorkspaceID)
		testutil.Call(t, testHandler.DeleteAttachment, req).Want(code)
	}
	remove(other, http.StatusForbidden)
	remove(testUserID, http.StatusNoContent)
	if got := detail(testWorkspaceID, testUserID); len(got) != 0 {
		t.Fatalf("still attached: %+v", got)
	}
}

func TestExperienceFeedbackLegacyBodyAttachmentVisibleFromHub(t *testing.T) {
	hub := setupExperienceFeedbackHub(t)
	reviewer := seedMemberInWorkspace(t, hub, "member")
	attachmentID := uuid.NewString()
	body := "![image.png](https://vertex-harness.poissonsoft.com" + util.AttachmentDownloadPath(attachmentID) + ")"
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Legacy feedback image")
	if _, err := testPool.Exec(t.Context(), `UPDATE experience_feedback SET body = $1 WHERE id = $2`, body, created.ID); err != nil {
		t.Fatal(err)
	}
	_, err := testHandler.Queries.CreateAttachment(t.Context(), db.CreateAttachmentParams{
		ID: parseUUID(attachmentID), WorkspaceID: parseUUID(testWorkspaceID), UploaderType: "member", UploaderID: parseUUID(testUserID),
		Filename: "image.png", Url: util.AttachmentDownloadPath(attachmentID), ContentType: "image/png", SizeBytes: 12,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = testPool.Exec(context.Background(), "DELETE FROM attachment WHERE id=$1", attachmentID) })

	req := withURLParams(asUser(newRequest(http.MethodGet, "/api/workspaces/"+hub+"/experience-feedback/"+created.DisplayID, nil), reviewer), "id", hub, "ref", created.DisplayID)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusOK).JSON(&detail)
	if len(detail.Attachments) != 1 || detail.Attachments[0].ID != attachmentID || detail.Attachments[0].URL == "" {
		t.Fatalf("legacy hub attachment = %+v, want one visible attachment", detail.Attachments)
	}

	store := &mockStorage{}
	origStorage, origCfg, origSigner := testHandler.Storage, testHandler.cfg, testHandler.CFSigner
	testHandler.Storage = store
	testHandler.cfg.AttachmentDownloadMode = "proxy"
	testHandler.CFSigner = nil
	t.Cleanup(func() {
		testHandler.Storage = origStorage
		testHandler.cfg = origCfg
		testHandler.CFSigner = origSigner
	})
	store.put(util.AttachmentDownloadPath(attachmentID), []byte("legacy feedback image"))
	downloadReq := httptest.NewRequest(http.MethodGet, util.AttachmentDownloadPath(attachmentID), nil)
	downloadReq.Header.Set("X-User-ID", reviewer)
	downloadResp := httptest.NewRecorder()
	newDownloadRouter().ServeHTTP(downloadResp, downloadReq)
	if downloadResp.Code != http.StatusOK || downloadResp.Body.String() != "legacy feedback image" {
		t.Fatalf("legacy hub attachment download = %d %q, want 200 and image", downloadResp.Code, downloadResp.Body.String())
	}
}

// feedbackSharedRuntimeRun seeds a run on a runtime that runtimeOwner shares:
// the agent belongs to agentOwner and originator triggered the task. It
// returns a request builder that stamps the task-token headers the way Auth
// does (X-User-ID is the runtime owner).
func feedbackSharedRuntimeRun(t *testing.T, runtimeOwner, agentOwner, originator string) func(method, path string, body any, params ...string) *http.Request {
	t.Helper()
	rt := dbfx.Runtime(t, "feedback-shared-rt-"+uuid.NewString()[:8], testutil.Cols{"owner_id": runtimeOwner})
	agentID := dbfx.Agent(t, "feedback-run-agent-"+uuid.NewString()[:8], rt, testutil.Cols{"owner_id": agentOwner})
	taskID := dbfx.Insert(t, "agent_task_queue", testutil.Cols{
		"agent_id":            agentID,
		"runtime_id":          rt,
		"status":              "running",
		"priority":            1,
		"originator_user_id":  originator,
		"accountable_user_id": originator,
		"originator_source":   "human",
	})
	return func(method, path string, body any, params ...string) *http.Request {
		req := newRequestAs(runtimeOwner, method, path, body)
		req.Header.Set("X-Workspace-ID", testWorkspaceID)
		req.Header.Set("X-Actor-Source", "task_token")
		req.Header.Set("X-Agent-ID", agentID)
		req.Header.Set("X-Task-ID", taskID)
		return withURLParams(req, params...)
	}
}

// viaTriggerRoute runs handler behind RequireTrigger or PreferTrigger, as the
// router mounts the feedback routes, after seeding the run like Auth does.
func viaTriggerRoute(next http.HandlerFunc, required bool) http.HandlerFunc {
	mw := testHandler.PreferTrigger(next)
	if required {
		mw = testHandler.RequireTrigger(next)
	}
	return func(w http.ResponseWriter, r *http.Request) {
		if run, ok := testHandler.taskRun(r); ok {
			r = r.WithContext(middleware.WithTaskRun(r.Context(), run))
		}
		mw.ServeHTTP(w, r)
	}
}

// A run on someone else's runtime files feedback for the person who
// triggered it and then acts as that person, never as the runtime owner.
func TestExperienceFeedbackDelegatedRunActsAsTrigger(t *testing.T) {
	withExperienceFeedbackV1(t)
	setupExperienceFeedbackHub(t) // testWorkspaceID is a source workspace
	originator := seedMemberInWorkspace(t, testWorkspaceID, "member")
	runtimeOwner := seedMemberInWorkspace(t, testWorkspaceID, "member")
	run := feedbackSharedRuntimeRun(t, runtimeOwner, originator, originator)
	base := "/api/workspaces/" + testWorkspaceID + "/experience-feedback"

	var created ExperienceFeedbackCreateResponse
	testutil.Call(t, viaTriggerRoute(testHandler.CreateExperienceFeedbackItem, true), run(http.MethodPost, base, map[string]any{
		"type_key":  "problem",
		"title":     "Filed by a shared-runtime run " + uuid.NewString()[:8],
		"body":      "",
		"scene_key": "feedback.hub",
	}, "id", testWorkspaceID)).Want(http.StatusCreated).JSON(&created)
	if created.Reporter.ID != originator {
		t.Fatalf("reporter = %s, want the originator %s", created.Reporter.ID, originator)
	}

	// The run may edit and attach to the feedback it just filed.
	ref := created.DisplayID
	testutil.Call(t, viaTriggerRoute(testHandler.UpdateExperienceFeedbackContent, true), run(http.MethodPut, base+"/"+ref, map[string]any{
		"title":     "Edited by the run",
		"body":      "",
		"scene_key": "feedback.hub",
	}, "id", testWorkspaceID, "ref", ref)).Want(http.StatusOK)
	attID := dbfx.Insert(t, "attachment", testutil.Cols{
		"workspace_id": testWorkspaceID, "uploader_type": "agent", "uploader_id": run(http.MethodGet, "/", nil).Header.Get("X-Agent-ID"),
		"filename": "f.png", "url": "https://cdn.example.com/" + uuid.NewString() + ".png", "content_type": "image/png", "size_bytes": 10,
	})
	testutil.Call(t, viaTriggerRoute(testHandler.AddExperienceFeedbackAttachment, true), run(http.MethodPost, base+"/"+ref+"/attachments", map[string]any{
		"attachment_id": attID,
	}, "id", testWorkspaceID, "ref", ref)).Want(http.StatusCreated)

	// Feedback the runtime owner reported stays theirs: the run can neither
	// edit it nor decide its verification.
	ownerFeedback := createHubFeedbackFrom(t, testWorkspaceID, runtimeOwner, "Runtime owner's own feedback")
	dbfx.Exec(t, `UPDATE experience_feedback SET status = 'awaiting_verification' WHERE id = $1`, ownerFeedback.ID)
	testutil.Call(t, viaTriggerRoute(testHandler.UpdateExperienceFeedbackContent, true), run(http.MethodPut, base+"/"+ownerFeedback.DisplayID, map[string]any{
		"title":     "Hijacked",
		"body":      "",
		"scene_key": "feedback.hub",
	}, "id", testWorkspaceID, "ref", ownerFeedback.DisplayID)).Want(http.StatusForbidden)
	testutil.Call(t, viaTriggerRoute(testHandler.TransitionExperienceFeedback, true), run(http.MethodPost, base+"/"+ownerFeedback.DisplayID+"/transitions", map[string]any{
		"action": "verify_pass",
	}, "id", testWorkspaceID, "ref", ownerFeedback.DisplayID)).Want(http.StatusForbidden)

	// Reads see the trigger's slice too: the detail of their own feedback
	// says they may edit it.
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, viaTriggerRoute(testHandler.GetExperienceFeedbackDetail, false), run(http.MethodGet, base+"/"+ref, nil,
		"id", testWorkspaceID, "ref", ref)).Want(http.StatusOK).JSON(&detail)
	if !detail.Permissions.CanEdit {
		t.Fatalf("permissions = %+v, want the trigger's own feedback editable", detail.Permissions)
	}
}

// A run of another person's agent has no trigger, so it cannot file feedback
// for whoever started it.
func TestExperienceFeedbackRunOfAnotherPersonsAgentCannotFile(t *testing.T) {
	withExperienceFeedbackV1(t)
	originator := seedMemberInWorkspace(t, testWorkspaceID, "member")
	agentOwner := seedMemberInWorkspace(t, testWorkspaceID, "member")
	run := feedbackSharedRuntimeRun(t, agentOwner, agentOwner, originator)
	before := experienceFeedbackCount(t)

	body := map[string]any{
		"type_key":  "problem",
		"title":     "Should not be filed " + uuid.NewString()[:8],
		"body":      "",
		"scene_key": "feedback.hub",
	}
	path := "/api/workspaces/" + testWorkspaceID + "/experience-feedback"
	testutil.Call(t, viaTriggerRoute(testHandler.CreateExperienceFeedbackItem, true), run(http.MethodPost, path, body, "id", testWorkspaceID)).Want(http.StatusForbidden)
	// Even without the route guard the handler refuses to file it.
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, run(http.MethodPost, path, body, "id", testWorkspaceID)).Want(http.StatusForbidden)
	if got := experienceFeedbackCount(t); got != before {
		t.Fatalf("feedback count changed from %d to %d", before, got)
	}
}

// Deleting a feedback removes its attachment rows and their stored objects.
func TestExperienceFeedbackDeleteRemovesAttachmentObjects(t *testing.T) {
	withExperienceFeedbackV1(t)
	store := &recordingStorage{}
	h := *testHandler
	h.Storage = store
	created := createFeedbackViaHandler(t, "Delete with attachment "+uuid.NewString()[:8], "")
	key := "workspaces/" + testWorkspaceID + "/" + uuid.NewString() + ".txt"
	attID := dbfx.Insert(t, "attachment", testutil.Cols{
		"workspace_id": testWorkspaceID, "uploader_type": "member", "uploader_id": testUserID,
		"filename": "evidence.txt", "url": "https://cdn.example.com/" + key, "content_type": "text/plain", "size_bytes": 7,
	})
	testutil.Call(t, h.AddExperienceFeedbackAttachment, withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/attachments", map[string]any{
			"attachment_id": attID,
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)).Want(http.StatusCreated)

	testutil.Call(t, h.DeleteExperienceFeedbackItem, withURLParams(
		asUser(newRequest(http.MethodDelete, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)).Want(http.StatusNoContent)

	if n := dbfx.Count(t, `SELECT count(*) FROM attachment WHERE id = $1`, attID); n != 0 {
		t.Fatalf("attachment rows after delete = %d, want 0", n)
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	if !slices.Contains(store.deleted, key) {
		t.Fatalf("deleted objects = %v, want %s", store.deleted, key)
	}
}

// Deleting the workspace that stores feedback also drops attachments bound to
// it from the source workspaces that accepted the uploads.
func TestDeleteAttachmentsOfWorkspaceFeedbackReachesSourceWorkspaces(t *testing.T) {
	withExperienceFeedbackV1(t)
	hubID := setupExperienceFeedbackHub(t)
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Hub feedback with a source upload")
	url := "https://cdn.example.com/workspaces/" + testWorkspaceID + "/" + uuid.NewString() + ".png"
	attID := dbfx.Insert(t, "attachment", testutil.Cols{
		"workspace_id": testWorkspaceID, "uploader_type": "member", "uploader_id": testUserID, "feedback_id": created.ID,
		"filename": "f.png", "url": url, "content_type": "image/png", "size_bytes": 10,
	})

	urls, err := testHandler.Queries.DeleteAttachmentsOfWorkspaceFeedback(context.Background(), parseUUID(hubID))
	if err != nil {
		t.Fatalf("delete feedback attachments: %v", err)
	}
	if !slices.Contains(urls, url) {
		t.Fatalf("returned urls = %v, want %s", urls, url)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM attachment WHERE id = $1`, attID); n != 0 {
		t.Fatalf("source workspace attachment rows = %d, want 0", n)
	}
}
