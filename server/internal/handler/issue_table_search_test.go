package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestIssueTableSearchTitleAndDescription(t *testing.T) {
	project := dbfx.Project(t, "Search project")
	dbfx.Issue(t, "Unrelated", testutil.Cols{"project_id": project, "description": "50X rateXlimit"})
	match := dbfx.Issue(t, "Release", testutil.Cols{"project_id": project, "description": "检查 50% Rate_limit"})
	dbfx.Issue(t, "Release", testutil.Cols{"description": "检查 50% Rate_limit"})
	search := func(text string) issueTableRowsResponse {
		t.Helper()
		var result issueTableRowsResponse
		testutil.Call(t, testHandler.ListIssueTableRows, newRequest(http.MethodPost, "/api/issues/table/rows", issueTableRowsRequest{
			Query: issueTableQuerySpec{
				Scope:  issueTableScope{Kind: "project", ProjectID: project},
				Sort:   issueTableSortRequest{Field: "title", Direction: "desc"},
				Search: text,
			},
			Group: issueTableGroupSpec{Kind: "none"}, Page: issueTablePageRequest{Limit: 1},
		})).Want(http.StatusOK).JSON(&result)
		return result
	}
	for _, query := range []string{"检查", "release 检查", "50%", "rate_LIMIT"} {
		result := search(query)
		if result.Total != 1 || len(result.Rows) != 1 || result.Rows[0].Issue.ID != match {
			t.Fatalf("search %q returned the wrong project window: %+v", query, result)
		}
	}
	if result := search("  "); result.Total != 2 || len(result.Rows) != 1 {
		t.Fatalf("empty search should keep the original page: %+v", result)
	}
}
