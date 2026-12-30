package handler

import (
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
)

// Exercise the same feedback through the web and CLI routes. A grant for
// one file must never become a grant for its entire source workspace.
func TestFeedbackHubAttachmentAccessMatrix(t *testing.T) {
	hub := setupExperienceFeedbackHub(t)
	reviewer := seedMemberInWorkspace(t, hub, "member")
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Mixed evidence")
	bound := seedUnboundAttachment(t, "bound.log")
	legacy := seedUnboundAttachment(t, "legacy.log")
	issueFile := seedUnboundAttachment(t, "issue.log")
	issue := seedExperienceFeedbackIssue(t)
	attachToFeedback(t, created.DisplayID, bound)
	if _, err := testPool.Exec(t.Context(), "UPDATE attachment SET issue_id = $2 WHERE id = $1", issueFile, issue); err != nil {
		t.Fatal(err)
	}
	body := "![legacy](" + util.AttachmentDownloadPath(legacy) + ") ![issue](" + util.AttachmentDownloadPath(issueFile) + ")"
	if _, err := testPool.Exec(t.Context(), "UPDATE experience_feedback SET body = $1 WHERE id = $2", body, created.ID); err != nil {
		t.Fatal(err)
	}
	store := installProxyModeStorage(t)
	for _, id := range []string{bound, legacy, issueFile} {
		store.put(util.AttachmentDownloadPath(id), []byte("example"))
	}

	for _, tc := range []struct {
		name, actor string
		web, cli    bool
	}{
		{"reviewer", "", true, false},
		{"task", "task_token", false, true},
		{"mcp", "mcp", false, false},
		{"workspace token", "pat", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := func(path string, params ...string) *http.Request {
				req := withURLParams(asUser(newRequest(http.MethodGet, path, nil), reviewer), params...)
				req.Header.Set("X-Workspace-ID", hub)
				if tc.actor == "pat" {
					req = req.WithContext(middleware.WithPersonalAccessToken(req.Context(), middleware.PATAuth{WorkspaceID: hub}))
				} else {
					req.Header.Set("X-Actor-Source", tc.actor)
				}
				if tc.actor == "task_token" {
					user := parseUUID(reviewer)
					run := middleware.NewTaskRun(user, user, user, pgtype.UUID{})
					req = req.WithContext(middleware.WithTaskRun(req.Context(), run))
				}
				return req
			}
			var detail ExperienceFeedbackDetailResponse
			req := request("/api/workspaces/"+hub+"/experience-feedback/"+created.DisplayID, "id", hub, "ref", created.DisplayID)
			testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusOK).JSON(&detail)
			if len(detail.Attachments) != 2 {
				t.Errorf("got %d attachments, want bound and legacy only", len(detail.Attachments))
			}
			links := map[string]string{}
			for _, att := range detail.Attachments {
				links[att.ID] = att.URL
			}
			for _, id := range []string{bound, legacy, issueFile} {
				path := util.AttachmentDownloadPath(id)
				web, cli := http.StatusNotFound, http.StatusNotFound
				if tc.web && id != issueFile {
					web = http.StatusOK
				}
				if tc.cli && id == bound {
					cli = http.StatusOK
				}
				link, listed := links[id]
				if listed != (id != issueFile) || (link != "") != (web == http.StatusOK) {
					t.Errorf("file %s listed=%v link=%q, expected web status %d", id, listed, link, web)
				}
				testutil.Call(t, testHandler.DownloadAttachment, request(path, "id", id)).Want(web)
				testutil.Call(t, testHandler.GetAttachmentByID, request("/api/attachments/"+id, "id", id)).Want(cli)
			}
		})
	}
}

// A failed membership lookup for a hub-local file cannot be recovered by
// treating the requested workspace as proof of membership.
func TestFeedbackHubLocalAttachmentRequiresMembership(t *testing.T) {
	hub := setupExperienceFeedbackHub(t)
	reviewer := seedMemberInWorkspace(t, hub, "member")
	created := createHubFeedbackFrom(t, hub, reviewer, "Local evidence")
	id := seedUnboundAttachment(t, "local.log")
	if _, err := testPool.Exec(t.Context(), "UPDATE attachment SET workspace_id=$2, feedback_id=$3, uploader_id=$4 WHERE id=$1", id, hub, created.ID, reviewer); err != nil {
		t.Fatal(err)
	}
	path := util.AttachmentDownloadPath(id)
	installProxyModeStorage(t).put(path, []byte("example"))
	for user, want := range map[string]int{testUserID: http.StatusNotFound, reviewer: http.StatusOK} {
		req := withURLParams(asUser(newRequest(http.MethodGet, path, nil), user), "id", id)
		testutil.Call(t, testHandler.DownloadAttachment, req).Want(want)
	}
}
