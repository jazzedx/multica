package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func callIssueContextExport(t *testing.T, issueID, rawQuery string) *testutil.Response {
	t.Helper()
	path := "/api/issues/" + issueID + "/context/export"
	if rawQuery != "" {
		path += "?" + rawQuery
	}
	req := withURLParam(newRequest(http.MethodGet, path, nil), "id", issueID)
	return testutil.Call(t, testHandler.ExportIssueContext, req)
}

func TestExportIssueContext_Markdown(t *testing.T) {
	requireIssueContextDB(t)

	projectID := issueContextWorkflowFixture(t, "导出步骤指令")
	parentID := dbfx.Issue(t, "export parent issue")
	issueID := dbfx.Issue(t, "export issue", testutil.Cols{
		"project_id":      projectID,
		"status":          "todo",
		"priority":        "high",
		"description":     "完整任务描述",
		"parent_issue_id": parentID,
	})
	childID := dbfx.Issue(t, "export child issue", testutil.Cols{
		"parent_issue_id": issueID,
		"status":          "in_progress",
	})
	dbfx.Comment(t, issueID, "root comment", testutil.Cols{
		"pinned_at":      testutil.Raw("now()"),
		"pinned_by_type": "member",
		"pinned_by_id":   testUserID,
	})
	dbfx.Comment(t, issueID, "reply comment")

	resp := callIssueContextExport(t, issueID, "").Want(http.StatusOK)
	if ct := resp.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/markdown") {
		t.Fatalf("content-type = %q", ct)
	}
	if cd := resp.Header().Get("Content-Disposition"); !strings.Contains(cd, "attachment") || !strings.Contains(cd, "-context.md") {
		t.Fatalf("content-disposition = %q", cd)
	}

	body := resp.Text()
	for _, want := range []string{
		"export issue",
		"完整任务描述",
		"**Priority**: high",
		"**Status**: todo",
		"**Parent**:",
		"export parent issue",
		"## Sub-issues",
		"do the thing",
		"export child issue",
		"root comment",
		"reply comment",
		"pinned",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("export missing %q\n---\n%s", want, body)
		}
	}
	_ = childID

	// An unsupported format is rejected rather than silently rendered.
	callIssueContextExport(t, issueID, "format=json").Want(http.StatusBadRequest)
	// Accepting the explicit markdown format keeps the endpoint documented.
	callIssueContextExport(t, issueID, "format=markdown").Want(http.StatusOK)
}

func TestExportIssueContext_UnknownIssue(t *testing.T) {
	requireIssueContextDB(t)
	callIssueContextExport(t, "00000000-0000-0000-0000-000000000000", "").Want(http.StatusNotFound)
}

func TestIssueExportURL(t *testing.T) {
	h := &Handler{}
	h.cfg.PublicURL = "https://example.test/"
	t.Setenv("MULTICA_APP_URL", "")
	t.Setenv("FRONTEND_ORIGIN", "")
	ws := db.Workspace{Slug: "vertex-ai"}
	if got, want := h.issueExportURL(ws, "VTX-1"), "https://example.test/vertex-ai/issues/VTX-1"; got != want {
		t.Fatalf("url = %q, want %q", got, want)
	}
	if got := h.issueExportURL(db.Workspace{}, "VTX-1"); got != "" {
		t.Fatalf("empty slug url = %q, want empty", got)
	}
	t.Setenv("MULTICA_APP_URL", "https://app.example.test")
	if got, want := h.issueExportURL(ws, "VTX-1"), "https://app.example.test/vertex-ai/issues/VTX-1"; got != want {
		t.Fatalf("app url = %q, want %q", got, want)
	}
}
