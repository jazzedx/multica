package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func seedFeedbackCommentAttachment(t *testing.T, contentType string, sizeBytes int, uploaderID string) string {
	t.Helper()
	return dbfx.Insert(t, "attachment", testutil.Cols{
		"workspace_id":  testWorkspaceID,
		"uploader_type": "member",
		"uploader_id":   uploaderID,
		"filename":      "shot.png",
		"url":           "https://example.test/shot.png",
		"content_type":  contentType,
		"size_bytes":    sizeBytes,
	})
}

func postFeedbackComment(t *testing.T, displayID, content string, attachmentIDs []string) *testutil.Response {
	t.Helper()
	body := map[string]any{"content": content}
	if attachmentIDs != nil {
		body["attachment_ids"] = attachmentIDs
	}
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+displayID+"/comments", body), testUserID),
		"id", testWorkspaceID, "ref", displayID,
	)
	return testutil.Call(t, testHandler.CreateExperienceFeedbackComment, req)
}

// VTX-549: a feedback comment can carry image attachments; the comment returns
// them, lists them after a refresh, and a text-only comment keeps its shape.
func TestExperienceFeedbackCommentImages(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Comment with screenshots")

	shot := seedFeedbackCommentAttachment(t, "image/png", 2048, testUserID)
	gif := seedFeedbackCommentAttachment(t, "image/gif", 1024, testUserID)
	var comment ExperienceFeedbackCommentView
	postFeedbackComment(t, created.DisplayID, "See the screenshots ![shot](/api/attachments/"+shot+"/download)", []string{shot, gif}).
		Want(http.StatusCreated).JSON(&comment)
	if len(comment.Attachments) != 2 {
		t.Fatalf("attachments = %+v, want 2 bound images", comment.Attachments)
	}
	for _, a := range comment.Attachments {
		if a.ID == "" || a.URL == "" || a.DownloadURL == "" || a.MarkdownURL == "" {
			t.Fatalf("attachment %+v has no usable URL", a)
		}
	}

	// Still there after a refresh.
	listed := listFeedbackCommentsForTest(t, created.DisplayID)
	if len(listed) != 1 || len(listed[0].Attachments) != 2 {
		t.Fatalf("listed comments = %+v, want one comment with 2 images", listed)
	}

	// The images belong to the comment, not the feedback's attachment list.
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)).Want(http.StatusOK).JSON(&detail)
	if len(detail.Attachments) != 0 {
		t.Fatalf("feedback attachments = %+v, want comment images excluded", detail.Attachments)
	}

	// A plain text comment has no attachments field at all.
	var plain ExperienceFeedbackCommentView
	postFeedbackComment(t, created.DisplayID, "Just text", nil).Want(http.StatusCreated).JSON(&plain)
	if len(plain.Attachments) != 0 {
		t.Fatalf("plain comment attachments = %+v, want none", plain.Attachments)
	}
}

func TestExperienceFeedbackCommentImagesRejectInvalidAttachments(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Invalid comment images")

	doc := seedFeedbackCommentAttachment(t, "text/plain", 1024, testUserID)
	huge := seedFeedbackCommentAttachment(t, "image/png", experienceFeedbackCommentAttachmentMaxBytes+1, testUserID)
	foreign := seedFeedbackCommentAttachment(t, "image/png", 1024, "00000000-0000-0000-0000-000000000099")

	for name, id := range map[string]string{
		"non-image":   doc,
		"oversized":   huge,
		"other owner": foreign,
	} {
		if resp := postFeedbackComment(t, created.DisplayID, "bad image", []string{id}); resp.Code != http.StatusBadRequest {
			t.Fatalf("%s: status = %d, want 400", name, resp.Code)
		}
	}

	// A file already bound to another feedback cannot be adopted.
	bound := seedFeedbackCommentAttachment(t, "image/png", 1024, testUserID)
	if _, err := testPool.Exec(t.Context(), `UPDATE attachment SET feedback_id = (SELECT id FROM experience_feedback WHERE workspace_id = $1 AND type_key = 'problem' AND number = $2) WHERE id = $3`,
		testWorkspaceID, created.Number, bound); err != nil {
		t.Fatalf("bind existing feedback: %v", err)
	}
	if resp := postFeedbackComment(t, created.DisplayID, "bound image", []string{bound}); resp.Code != http.StatusBadRequest {
		t.Fatalf("already bound: status = %d, want 400", resp.Code)
	}

	// Too many images.
	ids := make([]string, 0, experienceFeedbackCommentMaxAttachments+1)
	for i := 0; i < experienceFeedbackCommentMaxAttachments+1; i++ {
		ids = append(ids, seedFeedbackCommentAttachment(t, "image/png", 1024, testUserID))
	}
	if resp := postFeedbackComment(t, created.DisplayID, "too many", ids); resp.Code != http.StatusBadRequest {
		t.Fatalf("too many: status = %d, want 400", resp.Code)
	}

	// Nothing was committed by the refused attempts.
	if got := listFeedbackCommentsForTest(t, created.DisplayID); len(got) != 0 {
		t.Fatalf("comments = %+v, want none after rejected posts", got)
	}
}
