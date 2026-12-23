package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/internal/custom/runfast"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func requireIssueContextDB(t *testing.T) {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
}

func callIssueContext(t *testing.T, issueID, rawQuery string) *testutil.Response {
	t.Helper()
	path := "/api/issues/" + issueID + "/context"
	if rawQuery != "" {
		path += "?" + rawQuery
	}
	req := withURLParam(newRequest(http.MethodGet, path, nil), "id", issueID)
	return testutil.Call(t, testHandler.GetIssueContext, req)
}

func issueContextWorkflowFixture(t *testing.T, instructions string) string {
	t.Helper()
	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	wf := createTestWorkflowSteps(t, "ctx workflow "+suffix, []map[string]any{
		{"status_key": "todo", "handler": map[string]any{"type": "project_lead"}, "next_status_key": "in_progress", "instructions": "do the thing"},
		{"status_key": "in_progress", "handler": map[string]any{"type": "project_lead"}, "back_status_key": "todo", "instructions": instructions},
	})
	projectID := dbfx.Project(t, "ctx project "+suffix)
	setProjectWorkflow(t, projectID, map[string]any{"workflow_id": wf.ID}).Want(http.StatusOK)
	return projectID
}

func TestIssueContext_FullResponseAndFields(t *testing.T) {
	requireIssueContextDB(t)

	projectID := issueContextWorkflowFixture(t, "implement instructions")
	issueID := dbfx.Issue(t, "ctx full issue", testutil.Cols{
		"project_id":  projectID,
		"status":      "todo",
		"priority":    "high",
		"description": "issue description",
	})
	root1 := dbfx.Comment(t, issueID, " first   root\n\ncomment ", testutil.Cols{
		"created_at":     testutil.Raw("now() - interval '3 minutes'"),
		"pinned_at":      testutil.Raw("now()"),
		"pinned_by_type": "member",
		"pinned_by_id":   testUserID,
	})
	root2 := dbfx.Comment(t, issueID, "second root", testutil.Cols{
		"created_at": testutil.Raw("now() - interval '2 minutes'"),
	})
	dbfx.Comment(t, issueID, "pinned reply", testutil.Cols{
		"parent_id":      root2,
		"created_at":     testutil.Raw("now() - interval '1 minute'"),
		"pinned_at":      testutil.Raw("now()"),
		"pinned_by_type": "member",
		"pinned_by_id":   testUserID,
	})

	var got struct {
		Issue       *runfast.ContextIssue    `json:"issue"`
		Comments    *runfast.ContextComments `json:"comments"`
		Project     *runfast.ContextProject  `json:"project"`
		Workflow    *runfast.ContextWorkflow `json:"workflow"`
		GeneratedAt string                   `json:"generated_at"`
	}
	callIssueContext(t, issueID, "").Want(http.StatusOK).JSON(&got)

	if got.Issue == nil || got.Issue.ID != issueID || got.Issue.Title != "ctx full issue" ||
		got.Issue.Description != "issue description" || got.Issue.DescriptionTruncated ||
		got.Issue.Status != "todo" || got.Issue.Priority != "high" ||
		got.Issue.Labels == nil || len(got.Issue.Labels) != 0 ||
		got.Issue.UpdatedAt == "" || got.Issue.Identifier == "" {
		t.Fatalf("issue segment = %+v", got.Issue)
	}
	if got.Comments == nil || len(got.Comments.Roots) != 2 ||
		got.Comments.Limit != runfast.DefaultCommentLimit ||
		got.Comments.HasMore || got.Comments.BudgetTruncated {
		t.Fatalf("comments segment = %+v", got.Comments)
	}
	r1, r2 := got.Comments.Roots[0], got.Comments.Roots[1]
	if r1.ID != root1 || r1.AuthorType != "member" || r1.Excerpt != "first root comment" ||
		r1.ExcerptTruncated || !r1.Pinned || r1.ReplyCount != 0 || r1.CreatedAt == "" {
		t.Fatalf("root1 = %+v", r1)
	}
	if r2.ID != root2 || r2.Excerpt != "second root" || r2.ExcerptTruncated ||
		r2.Pinned || r2.ReplyCount != 1 || r2.LastActivityAt == "" {
		t.Fatalf("root2 = %+v", r2)
	}
	if r1.CreatedAt >= r2.CreatedAt {
		t.Fatalf("roots not oldest-first: %q then %q", r1.CreatedAt, r2.CreatedAt)
	}
	if got.Project == nil || got.Project.ID != projectID || got.Project.Title == "" ||
		got.Project.DescriptionTruncated {
		t.Fatalf("project segment = %+v", got.Project)
	}
	if got.Workflow == nil || got.Workflow.StatusKey != "todo" ||
		got.Workflow.NextStatusKey != "in_progress" || got.Workflow.BackStatusKey != "" ||
		got.Workflow.Instructions != "do the thing" || got.Workflow.InstructionsTruncated {
		t.Fatalf("workflow segment = %+v", got.Workflow)
	}
	if got.GeneratedAt == "" {
		t.Fatal("generated_at is empty")
	}

	// fields trims top-level segments, and omits unselected keys entirely.
	raw := map[string]json.RawMessage{}
	callIssueContext(t, issueID, "fields=workflow,issue").Want(http.StatusOK).JSON(&raw)
	if _, ok := raw["issue"]; !ok {
		t.Fatal("issue missing from selected fields")
	}
	if _, ok := raw["workflow"]; !ok {
		t.Fatal("workflow missing from selected fields")
	}
	if _, ok := raw["comments"]; ok {
		t.Fatal("comments present though not selected")
	}
	if _, ok := raw["project"]; ok {
		t.Fatal("project present though not selected")
	}
	if _, ok := raw["generated_at"]; !ok {
		t.Fatal("generated_at missing")
	}

	// comment_limit keeps the newest roots and reports has_more.
	var limited struct {
		Comments runfast.ContextComments `json:"comments"`
	}
	callIssueContext(t, issueID, "fields=comments&comment_limit=1").Want(http.StatusOK).JSON(&limited)
	if len(limited.Comments.Roots) != 1 || limited.Comments.Roots[0].ID != root2 || !limited.Comments.HasMore {
		t.Fatalf("limited comments = %+v", limited.Comments)
	}
}

func TestIssueContext_NullSegments(t *testing.T) {
	requireIssueContextDB(t)

	bareIssue := dbfx.Issue(t, "ctx bare issue")
	raw := map[string]json.RawMessage{}
	callIssueContext(t, bareIssue, "fields=project,workflow,comments").Want(http.StatusOK).JSON(&raw)
	if string(raw["project"]) != "null" {
		t.Fatalf("project = %s, want null", raw["project"])
	}
	if string(raw["workflow"]) != "null" {
		t.Fatalf("workflow = %s, want null", raw["workflow"])
	}
	var comments runfast.ContextComments
	if err := json.Unmarshal(raw["comments"], &comments); err != nil {
		t.Fatalf("decode comments: %v", err)
	}
	if comments.Roots == nil || len(comments.Roots) != 0 || comments.HasMore || comments.BudgetTruncated {
		t.Fatalf("empty comments = %+v", comments)
	}

	projectID := issueContextWorkflowFixture(t, "implement instructions")
	unknownStatusIssue := dbfx.Issue(t, "ctx unknown status", testutil.Cols{
		"project_id": projectID,
		"status":     "qa_unknown_status",
	})
	var missingStep struct {
		Project  *runfast.ContextProject  `json:"project"`
		Workflow *runfast.ContextWorkflow `json:"workflow"`
	}
	callIssueContext(t, unknownStatusIssue, "fields=project,workflow").Want(http.StatusOK).JSON(&missingStep)
	if missingStep.Project == nil || missingStep.Project.ID != projectID {
		t.Fatalf("project = %+v", missingStep.Project)
	}
	if missingStep.Workflow != nil {
		t.Fatalf("workflow = %+v, want null for status outside workflow", missingStep.Workflow)
	}
}

func TestIssueContext_Truncation(t *testing.T) {
	requireIssueContextDB(t)

	longInstructions := strings.Repeat("中", 2000) // 6000 bytes
	projectID := issueContextWorkflowFixture(t, longInstructions)
	issueID := dbfx.Issue(t, "ctx long issue", testutil.Cols{
		"project_id":  projectID,
		"status":      "in_progress",
		"description": strings.Repeat("a", runfast.DefaultDescriptionBytes+1),
	})
	dbfx.Exec(t, `UPDATE project SET description = $1 WHERE id = $2`,
		strings.Repeat("b", runfast.DefaultProjectDescriptionBytes+1), projectID)

	var got struct {
		Issue    runfast.ContextIssue    `json:"issue"`
		Project  runfast.ContextProject  `json:"project"`
		Workflow runfast.ContextWorkflow `json:"workflow"`
	}
	callIssueContext(t, issueID, "").Want(http.StatusOK).JSON(&got)

	if !got.Issue.DescriptionTruncated || len(got.Issue.Description) > runfast.DefaultDescriptionBytes ||
		!strings.HasSuffix(got.Issue.Description, "…") {
		t.Fatalf("issue description truncated=%v len=%d", got.Issue.DescriptionTruncated, len(got.Issue.Description))
	}
	if !got.Project.DescriptionTruncated || len(got.Project.Description) > runfast.DefaultProjectDescriptionBytes ||
		!strings.HasSuffix(got.Project.Description, "…") {
		t.Fatalf("project description truncated=%v len=%d", got.Project.DescriptionTruncated, len(got.Project.Description))
	}
	if got.Workflow.StatusKey != "in_progress" || got.Workflow.BackStatusKey != "todo" ||
		got.Workflow.NextStatusKey != "" || !got.Workflow.InstructionsTruncated ||
		len(got.Workflow.Instructions) > runfast.DefaultWorkflowInstructionsBytes ||
		!utf8.ValidString(got.Workflow.Instructions) || !strings.HasSuffix(got.Workflow.Instructions, "…") {
		t.Fatalf("workflow = %+v (instructions len %d)", got.Workflow, len(got.Workflow.Instructions))
	}
}

func TestIssueContext_CommentBudget(t *testing.T) {
	requireIssueContextDB(t)

	issueID := dbfx.Issue(t, "ctx budget issue")
	ids := make([]string, 0, runfast.MaxCommentLimit)
	content := strings.Repeat("a", runfast.DefaultExcerptBytes) // 400 bytes: fits the excerpt cap without truncation
	for i := 0; i < runfast.MaxCommentLimit; i++ {
		ids = append(ids, dbfx.Comment(t, issueID, content, testutil.Cols{
			"created_at": testutil.Raw(fmt.Sprintf("now() - interval '%d seconds'", 100-i)),
		}))
	}

	var got struct {
		Comments runfast.ContextComments `json:"comments"`
	}
	callIssueContext(t, issueID, fmt.Sprintf("fields=comments&comment_limit=%d", runfast.MaxCommentLimit)).
		Want(http.StatusOK).JSON(&got)
	if !got.Comments.BudgetTruncated || len(got.Comments.Roots) != runfast.MaxCommentLimit {
		t.Fatalf("comments = %+v", got.Comments)
	}
	total := 0
	cleared := 0
	for i, root := range got.Comments.Roots {
		if root.ID != ids[i] {
			t.Fatalf("root %d id = %q, want %q (oldest-first order)", i, root.ID, ids[i])
		}
		if root.Excerpt == "" {
			if !root.ExcerptTruncated {
				t.Fatalf("root %d empty excerpt without truncated flag", i)
			}
			cleared++
			continue
		}
		if root.ExcerptTruncated {
			t.Fatalf("root %d retained excerpt marked truncated", i)
		}
		total += len(root.Excerpt)
	}
	if cleared == 0 || cleared >= len(got.Comments.Roots) {
		t.Fatalf("cleared roots = %d of %d", cleared, len(got.Comments.Roots))
	}
	if total > runfast.DefaultExcerptBudgetBytes {
		t.Fatalf("retained excerpt bytes = %d > budget %d", total, runfast.DefaultExcerptBudgetBytes)
	}
	// The cleared roots must form an oldest-first prefix.
	for i := 0; i < cleared; i++ {
		if got.Comments.Roots[i].Excerpt != "" {
			t.Fatalf("cleared roots are not an oldest-first prefix at %d", i)
		}
	}
	if got.Comments.Roots[cleared].Excerpt == "" {
		t.Fatalf("root %d should retain an excerpt after clearing %d roots", cleared, cleared)
	}
}

func TestIssueContext_Errors(t *testing.T) {
	requireIssueContextDB(t)

	issueID := dbfx.Issue(t, "ctx error issue")

	for _, query := range []string{"fields=issue,,comments", "fields=bogus", "fields=issue,%20"} {
		var body map[string]string
		callIssueContext(t, issueID, query).Want(http.StatusBadRequest).JSON(&body)
		if body["error"] != "invalid fields" {
			t.Fatalf("%s error body = %v, want invalid fields", query, body)
		}
	}
	for _, query := range []string{"comment_limit=0", "comment_limit=101", "comment_limit=abc"} {
		var body map[string]string
		callIssueContext(t, issueID, query).Want(http.StatusBadRequest).JSON(&body)
		if body["error"] != "invalid comment_limit" {
			t.Fatalf("%s error body = %v, want invalid comment_limit", query, body)
		}
	}
	var notFound map[string]string
	callIssueContext(t, "00000000-0000-0000-0000-000000000001", "").Want(http.StatusNotFound).JSON(&notFound)
	if notFound["error"] != "issue not found" {
		t.Fatalf("404 body = %v", notFound)
	}
}
